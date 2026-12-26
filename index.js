'use strict';

/**
 * ============================================================
 *  Minecraft AFK Bot v3.0 - Advanced Edition
 * ============================================================
 *  Modular architecture:
 *    src/config.js            - settings loader (defaults merge)
 *    src/state.js             - shared bot state
 *    src/utils/logger.js      - logging
 *    src/bot/botManager.js    - bot lifecycle & reconnection engine
 *    src/bot/modules/*        - in-game modules (anti-afk, combat, ...)
 *    src/notifications/*      - Discord webhook + Telegram
 *    src/keepalive.js         - memory monitor
 *
 *  Entry point: wires everything together and installs crash recovery.
 */

const { loadConfig, getConfig, SETTINGS_PATH } = require('./src/config');
const { botState } = require('./src/state');
const { BotManager } = require('./src/bot/botManager');
const { notify } = require('./src/notifications');
const discordLog = require('./src/notifications/discord');
const { startMemoryMonitor } = require('./src/keepalive');
const readline = require('readline');

// Load settings (merged with defaults)
loadConfig();
const config = getConfig();

// Create the bot manager
const botManager = new BotManager(config, notify);

// Memory logging
startMemoryMonitor();

// ---------- Console commands (works locally; harmless on Render) ----------
// say <msg>  - chat message | cmd <cmd> - server command | status | reconnect
if (config.modules && config.modules['console-commands']) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!botManager.isConnected()) {
      console.log('[Console] Bot not connected');
      return;
    }
    if (trimmed.startsWith('say ')) {
      botManager.sendChat(trimmed.slice(4));
    } else if (trimmed.startsWith('cmd ')) {
      botManager.sendChat('/' + trimmed.slice(4));
    } else if (trimmed === 'status') {
      console.log(`Connected: ${botState.connected}, Uptime: ${Math.floor((Date.now() - botState.startTime) / 1000)}s`);
    } else if (trimmed === 'reconnect') {
      console.log('[Console] Manual reconnect requested');
      botManager.reconnectNow();
    } else {
      botManager.sendChat(trimmed);
    }
  });
}

// ---------- Crash recovery - immortal mode ----------
process.on('uncaughtException', (err) => {
  const msg = (err && err.message) || 'Unknown';
  console.log(`[FATAL] Uncaught Exception: ${msg}`);

  const isNetworkError = msg.includes('PartialReadError') || msg.includes('ECONNRESET') ||
    msg.includes('EPIPE') || msg.includes('ETIMEDOUT') || msg.includes('timed out') ||
    msg.includes('write after end') || msg.includes('This socket has been ended');

  if (isNetworkError) {
    console.log('[FATAL] Known network/protocol error - recovering gracefully...');
  }

  if (config.utils && config.utils['auto-reconnect']) {
    botManager.crashRecover(isNetworkError);
  }
});

process.on('unhandledRejection', (reason) => {
  console.log(`[FATAL] Unhandled Rejection: ${reason}`);
});

process.on('SIGTERM', () => {
  console.log('[System] SIGTERM received.');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('[System] Manual stop requested. Exiting...');
  process.exit(0);
});

// ---------- Boot banner ----------
console.log('='.repeat(56));
console.log('   Minecraft AFK Bot v3.0 - Advanced Edition');
console.log('='.repeat(56));
console.log(`   Server          : ${config.server.ip}:${config.server.port}`);
console.log(`   Bot username    : ${config['bot-account'].username}`);
console.log(`   MC Version      : ${config.server.version || 'auto-detect'}`);
console.log(`   Auto-Reconnect  : ${config.utils['auto-reconnect'] ? 'Enabled' : 'Disabled'}`);
console.log(`   Discord notify  : ${discordLog.isConfigured(config.discord) ? 'Enabled' : 'Disabled'}`);
console.log(`   Telegram notify : ${config.telegram && config.telegram.enabled ? 'Enabled' : 'Disabled'}`);
console.log(`   Settings file   : ${SETTINGS_PATH}`);
console.log('='.repeat(56));

console.log('');

// Start the bot
botManager.createBot();
