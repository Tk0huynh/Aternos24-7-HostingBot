'use strict';

/**
 * ============================================================
 *  Minecraft AFK Bot v3.4 - Discord Panel + Player-Aware
 * ============================================================
 *  Modular architecture:
 *    src/config.js              - settings loader (defaults merge)
 *    src/state.js               - shared bot state
 *    src/utils/logger.js        - logging
 *    src/utils/serverPing.js    - Server List Ping while the bot is out
 *    src/bot/botManager.js      - bot lifecycle & reconnection engine
 *    src/bot/playerGuard.js     - leaves for online players, rejoins when empty
 *    src/bot/modules/*          - in-game modules (anti-afk, combat, ...)
 *    src/discord/*              - Discord bot, control panel & commands
 *    src/notifications/*        - Discord (channel/webhook) + Telegram
 *    src/control.js             - control API shared by Discord & console
 *    src/keepalive.js           - memory monitor
 *
 *  Entry point: wires everything together and installs crash recovery.
 */

const path = require('path');
const readline = require('readline');
const { loadEnvFile } = require('./src/utils/loadEnv');

// Load local secrets (webhook URLs, tokens) from .env before reading settings.
// Variables already set in the hosting environment take precedence.
loadEnvFile(path.join(__dirname, '.env'));

const { loadConfig, getConfig, SETTINGS_PATH } = require('./src/config');
const { botState } = require('./src/state');
const { BotManager } = require('./src/bot/botManager');
const { PlayerGuard } = require('./src/bot/playerGuard');
const { notify } = require('./src/notifications');
const discordNotify = require('./src/notifications/discord');
const { createControl } = require('./src/control');
const { createDiscordBridge } = require('./src/discord/bridge');
const { createWebhookPanel } = require('./src/discord/webhookPanel');
const { resolveDiscordSettings } = require('./src/discord/settings');
const { startMemoryMonitor } = require('./src/keepalive');

loadConfig();
const config = getConfig();

// ---------- wire subsystems ----------

const botManager = new BotManager(config, notify);
const playerGuard = new PlayerGuard({ config, botManager, notify });
const control = createControl({ config, botManager, playerGuard });
const discordBridge = createDiscordBridge({ config, control });
const webhookPanel = createWebhookPanel({ config, control });

// ---------- boot banner ----------

const discordCfg = resolveDiscordSettings(config.discord);
const interactivePanelActive = !!(discordCfg.enabled && discordCfg.botToken && discordCfg.controlChannelId);
const webhookPanelActive = !interactivePanelActive &&
  discordNotify.isPanelConfigured(config.discord) &&
  config.discord.webhookPanel !== false;
let panelBanner = 'Disabled';
if (interactivePanelActive) {
  panelBanner = 'Enabled (Discord bot, interactive buttons)';
} else if (webhookPanelActive) {
  panelBanner = 'Enabled (webhook, read-only status)';
} else if (discordCfg.enabled && !discordCfg.botToken) {
  panelBanner = 'Disabled (no bot token / webhook panel off)';
} else if (discordCfg.enabled && !discordCfg.controlChannelId) {
  panelBanner = 'Disabled (no channel ID)';
}
const notifyBanner = discordNotify.isConfigured(config.discord) ? 'Enabled' : 'Disabled';
const statusWebhookActive = discordNotify.hasWebhook(config.discord, 'status');

console.log(`--------------------------------------------------`);
console.log(` Minecraft AFK Bot v3.4 - Discord Panel + Player-Aware`);
console.log(`--------------------------------------------------`);
console.log(` Config         : ${SETTINGS_PATH}`);
console.log(` Server         : ${config.server.ip}:${config.server.port}`);
console.log(` Bot Account    : ${config['bot-account'].username} (${config['bot-account'].type})`);
console.log(` Discord Panel  : ${panelBanner}`);
console.log(` Discord Notify : ${notifyBanner}${statusWebhookActive ? ' (webhook)' : ''}`);
console.log(` Player-Aware   : ${playerGuard.isEnabled() ? 'Enabled (leaves for players, rejoins when empty)' : 'Disabled'}`);
console.log(`--------------------------------------------------`);

startMemoryMonitor();

// ---------- console commands ----------
// Works when stdin is attached (local terminal, Pterodactyl, etc.). On hosts
// without an interactive stdin (Render, Railway) the interface just stays idle.

function startConsoleCommands() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    try {
      if (trimmed === 'status') {
        console.log(`[Console] ${control.statusText().replace(/\n/g, ' | ')}`);
      } else if (trimmed === 'connect') {
        console.log('[Console]', control.connect().msg);
      } else if (trimmed === 'disconnect') {
        console.log('[Console]', control.disconnect().msg);
      } else if (trimmed === 'reconnect') {
        console.log('[Console]', control.reconnect().msg);
      } else if (trimmed === 'help' || trimmed === '?') {
        console.log('[Console] Commands: status, players, connect, disconnect, reconnect, playermode on|off, say <text>, cmd <command>');
      } else if (trimmed === 'players') {
        const st = control.status();
        console.log(`[Console] Player mode: ${st.playerMode ? 'ON' : 'OFF'} | Players online: ${st.playersKnown ? st.playersOnline : 'unknown'}`);
      } else if (trimmed === 'playermode on' || trimmed === 'playermode off') {
        console.log('[Console]', control.setPlayerMode(trimmed.endsWith('on')).msg);
      } else if (trimmed.startsWith('say ')) {
        console.log('[Console]', control.chat(trimmed.slice(4)).msg);
      } else if (trimmed.startsWith('cmd ')) {
        console.log('[Console]', control.command(trimmed.slice(4)).msg);
      } else if (!botManager.isConnected()) {
        console.log('[Console] Bot is not connected — use: connect, status, help');
      } else {
        console.log('[Console]', control.chat(trimmed).msg);
      }
    } catch (err) {
      console.log('[Console]', err.message);
    }
  });
}

startConsoleCommands();

// ---------- crash recovery ----------

function isNetworkError(err) {
  const msg = `${(err && err.message) || err} ${(err && err.code) || ''}`.toLowerCase();
  return ['econnreset', 'etimedout', 'econnrefused', 'enotfound', 'epipe', 'socket hang up', 'network', 'read econn'].some((k) => msg.includes(k));
}

process.on('uncaughtException', (err) => {
  console.log(`[FATAL] Uncaught exception: ${err && err.stack ? err.stack : err}`);
  botManager.crashRecover(isNetworkError(err));
});

process.on('unhandledRejection', (reason) => {
  console.log(`[FATAL] Unhandled rejection: ${reason && reason.stack ? reason.stack : reason}`);
});

function shutdown(code) {
  try {
    playerGuard.shutdown();
    webhookPanel.stop();
    discordBridge.stop();
    botManager.clearBotTimeouts();
    botManager.clearAllIntervals();
    botManager.detachAndEndBot();
  } catch (err) {
    // ignore shutdown errors
  }
  process.exit(code);
}

process.on('SIGINT', () => {
  console.log('\n[INFO] Shutting down...');
  shutdown(0);
});

process.on('SIGTERM', () => {
  console.log('[INFO] Shutting down...');
  shutdown(0);
});

// ---------- start ----------

async function main() {
  // Set up Discord logging/panel first, so the first "Server ONLINE"
  // announcement and startup logs can reach the channel.
  await discordBridge.init();
  // Webhook-only mode (no bot token): post/edit a live read-only status panel.
  if (!interactivePanelActive) await webhookPanel.init();
  botManager.createBot();
}

main().catch((err) => {
  console.log(`[ERROR] Startup error: ${err && err.stack ? err.stack : err}`);
  botManager.createBot();
});
