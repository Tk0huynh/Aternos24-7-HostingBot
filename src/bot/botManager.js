'use strict';

/**
 * BotManager - owns the mineflayer bot instance and its full lifecycle:
 * creation, connection timeouts, reconnection with exponential backoff,
 * throttle detection, periodic rejoin
 * and crash-recovery support.
 */
const mineflayer = require('mineflayer');
const { Movements, pathfinder } = require('mineflayer-pathfinder');
const { initializeModules } = require('./modules');
const { log } = require('../utils/logger');
const { botState } = require('../state');

class BotManager {
  constructor(config, notifyFn) {
    this.config = config;
    this.notify = notifyFn;
    this.bot = null;

    // Timers
    this.activeIntervals = [];
    this.reconnectTimeoutId = null;
    this.connectionTimeoutId = null;
    this.periodicRejoinTimeoutId = null;
    this.isReconnecting = false;
    this.spawnHandled = false;
  }

  // ---------- interval registry (leak-safe) ----------

  addInterval(callback, delay) {
    const id = setInterval(callback, delay);
    this.activeIntervals.push(id);
    return id;
  }

  clearAllIntervals() {
    if (this.activeIntervals.length) {
      log('Cleanup', `Clearing ${this.activeIntervals.length} intervals`);
      this.activeIntervals.forEach(id => clearInterval(id));
      this.activeIntervals = [];
    }
  }

  // ---------- timeout helpers ----------

  clearBotTimeouts() {
    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId);
      this.reconnectTimeoutId = null;
    }
    if (this.connectionTimeoutId) {
      clearTimeout(this.connectionTimeoutId);
      this.connectionTimeoutId = null;
    }
  }

  // ---------- reconnection delay ----------

  getReconnectDelay() {
    if (botState.wasThrottled) {
      botState.wasThrottled = false;
      const throttleDelay = 60000 + Math.floor(Math.random() * 60000);
      log('Bot', `Throttle detected - using extended delay: ${throttleDelay / 1000}s`);
      return throttleDelay;
    }

    // Back off after a duplicate-login kick: stop the endless tug-of-war
    // between two sessions sharing one username. The OTHER session then
    // holds the name and stabilizes instead of both sides kicking each
    // other every few seconds.
    if (botState.wasDuplicateLogin) {
      botState.wasDuplicateLogin = false;
      const dupDelay = 45000 + Math.floor(Math.random() * 30000);
      log('Bot', `Duplicate-login kick - backing off ${Math.round(dupDelay / 1000)}s to avoid the username war`);
      return dupDelay;
    }

    const utils = this.config.utils || {};
    const baseDelay = utils['auto-reconnect-delay'] || 3000;
    const maxDelay = utils['max-reconnect-delay'] || 120000;
    const delay = Math.min(baseDelay * Math.pow(2, botState.reconnectAttempts), maxDelay);
    return delay + Math.floor(Math.random() * 2000);
  }

  // ---------- console command API ----------

  /** Force an immediate reconnect (skips the auto-reconnect config) */
  reconnectNow() {
    log('Bot', 'Manual reconnect requested');
    botState.forceReconnect = true;
    if (this.bot) {
      try {
        this.bot.removeAllListeners();
        this.bot.end();
      } catch (e) { /* ignore */ }
      this.bot = null;
    }
    this.clearBotTimeouts();
    this.clearAllIntervals();
    botState.connected = false;
    this.isReconnecting = false;
    setTimeout(() => this.createBot(), 1000);
  }

  /** True when a bot object exists and is connected */
  isConnected() {
    return !!(this.bot && botState.connected);
  }

  /** Send a chat message or command to the server. Returns error string or null. */
  sendChat(message) {
    if (!this.isConnected()) return 'Bot is not connected';
    if (!message || !String(message).trim()) return 'Empty message';
    try {
      this.bot.chat(String(message).trim());
      return null;
    } catch (e) {
      return e.message;
    }
  }

  // ---------- core lifecycle ----------

  createBot() {
    if (this.isReconnecting) {
      log('Bot', 'Already reconnecting, skipping...');
      return;
    }

    // Cleanup previous bot properly to avoid ghost bots
    if (this.bot) {
      this.clearAllIntervals();
      try {
        this.bot.removeAllListeners();
        this.bot.end();
      } catch (e) {
        log('Cleanup', `Error ending previous bot: ${e.message}`);
      }
      this.bot = null;
    }

    const server = this.config.server || {};
    const account = this.config['bot-account'] || {};
    log('Bot', 'Creating bot instance...');
    log('Bot', `Connecting to ${server.ip}:${server.port}`);

    try {
      // version:false lets mineflayer auto-detect the server version
      const botVersion = server.version && String(server.version).trim() !== '' ? server.version : false;
      this.bot = mineflayer.createBot({
        username: account.username,
        password: account.password || undefined,
        auth: account.type,
        host: server.ip,
        port: server.port,
        version: botVersion,
        hideErrors: false,
        checkTimeoutInterval: 600000
      });

      this.bot.loadPlugin(pathfinder);
      botState.username = account.username;

      // Connection timeout - end the dead attempt and schedule a retry
      this.clearBotTimeouts();
      this.connectionTimeoutId = setTimeout(() => {
        if (!botState.connected) {
          log('Bot', 'Connection timeout - no spawn received');
          try {
            this.bot.removeAllListeners();
            this.bot.end();
          } catch (e) { /* ignore */ }
          this.bot = null;
          this.scheduleReconnect();
        }
      }, 150000); // 150s - Aternos can take 90-120s to spawn a player

      this.wireEvents();
    } catch (err) {
      log('Bot', `Failed to create bot: ${err.message}`);
      this.scheduleReconnect();
    }
  }

  wireEvents() {
    const bot = this.bot;
    const cfg = this.config;

    // Guard against spawn firing twice (happens on some servers)
    this.spawnHandled = false;

    bot.once('spawn', () => {
      if (this.spawnHandled) return;
      this.spawnHandled = true;

      this.clearBotTimeouts();
      botState.connected = true;
      botState.forceReconnect = false;
      botState.lastActivity = Date.now();
      botState.reconnectAttempts = 0;
      this.isReconnecting = false;

      log('Bot', `[+] Successfully spawned on server! (Version: ${bot.version})`);
      this.notify(cfg, 'connect', `Connected to \`${cfg.server.ip}\``);

      // Use bot.version (auto-detected) so minecraft-data always matches the server
      const mcData = require('minecraft-data')(bot.version);
      const defaultMove = new Movements(bot, mcData);
      defaultMove.allowFreeMotion = false;
      defaultMove.canDig = false;
      defaultMove.liquidCost = 1000;
      defaultMove.fallDamageCost = 1000;

      // Module context - alive() guards every interval, touch() tracks activity
      const ctx = {
        config: cfg,
        intervals: { add: (fn, d) => this.addInterval(fn, d) },
        log,
        alive: () => !!(this.bot && botState.connected && this.bot.entity),
        touch: () => { botState.lastActivity = Date.now(); }
      };

      initializeModules(bot, mcData, defaultMove, ctx);

      // Optional creative mode attempt (requires OP)
      setTimeout(() => {
        if (this.isConnected() && cfg.server && cfg.server['try-creative']) {
          bot.chat('/gamemode creative');
          log('INFO', 'Attempted to set creative mode (requires OP)');
        }
      }, 3000);

      // Creative-mode confirmation listener
      bot.on('messagestr', (message) => {
        if (
          message.includes('commands.gamemode.success.self') ||
          message.includes('Set own game mode to Creative Mode')
        ) {
          log('INFO', 'Bot is now in Creative Mode.');
        }
      });
    });

    // 'kicked' fires before 'end'. Do NOT reconnect here -
    // 'end' is the single source of reconnect truth (prevents double-trigger).
    bot.on('kicked', (reason) => {
      const kickReason = typeof reason === 'object' ? JSON.stringify(reason) : String(reason);
      log('Bot', `Kicked: ${kickReason}`);
      botState.connected = false;
      this.clearAllIntervals();

      const reasonStr = kickReason.toLowerCase();
      if (reasonStr.includes('throttl') || reasonStr.includes('wait before reconnect') || reasonStr.includes('too fast')) {
        log('Bot', 'Throttle kick detected - will use extended reconnect delay');
        botState.wasThrottled = true;
      }

      // Duplicate-login war: another session/bot is using the SAME username.
      // Typical when the bot is deployed on TWO hosts at once (Render + Railway,
      // two services, or a local copy) - each login kicks the other forever.
      if (reasonStr.includes('another location') || reasonStr.includes('already logged in') || reasonStr.includes('you logged in from')) {
        botState.wasDuplicateLogin = true;
        botState.duplicateLoginKicks = (botState.duplicateLoginKicks || 0) + 1;
        log('Bot', 'DUPLICATE LOGIN detected - another session is using this username!');
        log('Bot', '>> If this bot runs on two hosts (Render + Railway, two services, local copy), STOP one of them.');
        this.notify(cfg, 'duplicate-login', 'Another session is using the bot username - stop the second instance!');
      }

      this.notify(cfg, 'kick', kickReason.slice(0, 300));
    });

    // 'end' handles all reconnection logic
    bot.on('end', (reason) => {
      log('Bot', `Disconnected: ${reason || 'Unknown reason'}`);
      const wasForced = botState.forceReconnect;
      botState.connected = false;
      this.clearAllIntervals();
      this.spawnHandled = false;

      if (reason !== 'Periodic Rejoin') {
        this.notify(cfg, 'disconnect', reason || 'Unknown');
      }

      if (wasForced) {
        // reconnectNow() already schedules the retry itself
        return;
      }

      const utils = cfg.utils || {};
      if (utils['auto-reconnect']) {
        this.scheduleReconnect();
      }
    });

    bot.on('error', (err) => {
      const msg = (err && err.message) || '';
      log('Bot', `Error: ${msg}`);
      // Don't reconnect on error - the 'end' event handles it
    });
  }

  scheduleReconnect() {
    this.clearBotTimeouts();

    // Don't stack reconnects if one is already pending
    if (this.isReconnecting) {
      log('Bot', 'Reconnect already scheduled, skipping duplicate.');
      return;
    }
    this.isReconnecting = true;
    botState.reconnectAttempts++;

    const delay = this.getReconnectDelay();
    log('Bot', `Reconnecting in ${Math.round(delay / 1000)}s (attempt #${botState.reconnectAttempts})`);

    this.reconnectTimeoutId = setTimeout(() => {
      this.reconnectTimeoutId = null;
      this.isReconnecting = false;
      this.createBot();
    }, delay);
  }

  // ---------- periodic rejoin ----------

  schedulePeriodicRejoin() {
    const pr = (this.config.utils && this.config.utils['periodic-rejoin']) || {};
    if (!pr.enabled) return;

    const min = (pr['min-interval'] || 20) * 60 * 1000;
    const max = (pr['max-interval'] || 60) * 60 * 1000;
    const delay = min + Math.floor(Math.random() * (max - min));

    this.periodicRejoinTimeoutId = setTimeout(() => {
      if (!this.isConnected()) return;
      log('Bot', 'Periodic rejoin triggered - cycling connection');
      try {
        this.bot.end('Periodic Rejoin');
      } catch (e) { /* ignore */ }
    }, delay);
  }

  // ---------- crash recovery (called from process handlers) ----------

  crashRecover(isNetworkError) {
    this.clearAllIntervals();
    botState.connected = false;

    // Reset a stuck reconnect flag (old code had a ReferenceError here!)
    if (this.isReconnecting) {
      log('FATAL', 'isReconnecting was stuck - resetting before crash recovery');
      this.isReconnecting = false;
      if (this.reconnectTimeoutId) {
        clearTimeout(this.reconnectTimeoutId);
        this.reconnectTimeoutId = null;
      }
    }

    setTimeout(() => {
      this.scheduleReconnect();
    }, isNetworkError ? 5000 : 10000);
  }
}

module.exports = { BotManager };
