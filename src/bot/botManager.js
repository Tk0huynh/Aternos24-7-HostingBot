'use strict';

/**
 * BotManager - owns the mineflayer bot instance and its full lifecycle:
 * creation, connection timeouts, reconnection with exponential backoff,
 * throttle detection, periodic rejoin, manual stop/start, player-aware
 * suspension and crash-recovery support.
 *
 * Emits: 'spawn' (bot), 'end' (reason), 'playerJoined' (name),
 *        'playerLeft' (name), 'status'
 */
const { EventEmitter } = require('events');
const mineflayer = require('mineflayer');
const { Movements, pathfinder } = require('mineflayer-pathfinder');
const { initializeModules } = require('./modules');
const { log } = require('../utils/logger');
const { botState } = require('../state');

class BotManager extends EventEmitter {
  constructor(config, notifyFn) {
    super();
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
      this.activeIntervals.forEach((id) => clearInterval(id));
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

  /** Detach all listeners and close the current socket without triggering lifecycle events. */
  detachAndEndBot() {
    const old = this.bot;
    this.bot = null;
    if (!old) return;
    try {
      old.removeAllListeners();
      old.end();
    } catch (e) {
      log('Cleanup', `Error ending bot: ${e.message}`);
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

  // ---------- public control API ----------

  /**
   * Start the bot now (cancels pending reconnects, resets the manual-stop flag).
   * Used by the control panel / console.
   */
  connectNow() {
    this.clearBotTimeouts();
    this.clearAllIntervals();
    this.isReconnecting = false;
    this.spawnHandled = false;

    botState.stopped = false;
    botState.yielded = false;
    botState.yieldedAt = 0;
    botState.yieldReason = '';
    botState.pingError = '';
    botState.connected = false;
    botState.connectedAt = 0;
    botState.forceReconnect = false;
    botState.reconnectAttempts = 0;

    this.detachAndEndBot();
    log('Bot', 'Manual connect requested');
    this.createBot();
    this.emit('status');
  }

  /** Manual disconnect: stop the bot and pause auto-reconnect until Connect is pressed. */
  disconnect() {
    log('Bot', 'Manual disconnect requested');
    this.clearBotTimeouts();
    this.clearAllIntervals();
    this.isReconnecting = false;
    this.spawnHandled = false;

    botState.stopped = true;
    botState.forceReconnect = false;
    botState.connected = false;
    botState.connectedAt = 0;
    botState.reconnectAttempts = 0;

    this.detachAndEndBot();
    this.notify(this.config, 'info', 'Bot disconnected manually. Press Connect / Reconnect to start it again.');
    this.emit('end', 'Manual disconnect');
    this.emit('status');
  }

  /** Force an immediate reconnect (skips the auto-reconnect delay). */
  reconnectNow(delayMs = 1000) {
    log('Bot', 'Manual reconnect requested');
    this.clearBotTimeouts();
    this.clearAllIntervals();
    this.isReconnecting = false;
    this.spawnHandled = false;

    botState.stopped = false;
    botState.yielded = false;
    botState.yieldedAt = 0;
    botState.yieldReason = '';
    botState.pingError = '';
    botState.connected = false;
    botState.connectedAt = 0;
    botState.forceReconnect = true;
    botState.reconnectAttempts = 0;

    this.detachAndEndBot();
    this.reconnectTimeoutId = setTimeout(() => {
      this.reconnectTimeoutId = null;
      botState.forceReconnect = false;
      this.createBot();
    }, delayMs);
    this.emit('status');
  }

  /**
   * Player-aware leave: close the connection without logging a disconnect,
   * without scheduling a reconnect and without announcing the server offline.
   * PlayerGuard takes over from here and calls resumeFromYield() later.
   */
  suspendForPlayers(reason = 'Player joined') {
    log('Bot', `Leaving the server for player-aware mode (${reason})`);
    this.clearBotTimeouts();
    this.clearAllIntervals();
    this.isReconnecting = false;
    this.spawnHandled = false;

    botState.connected = false;
    botState.connectedAt = 0;
    botState.forceReconnect = false;

    this.detachAndEndBot();
    this.emit('status');
  }

  /** Rejoin after player-aware mode (called by PlayerGuard when the server is empty). */
  resumeFromYield() {
    botState.yielded = false;
    botState.yieldedAt = 0;
    botState.yieldReason = '';
    botState.pingError = '';
    log('Bot', 'Player-aware rejoin - connecting now');
    this.connectNow();
  }

  /** True when a bot object exists and is connected */
  isConnected() {
    return !!(this.bot && botState.connected);
  }

  /** Player names currently in the tab list, excluding the bot itself. */
  getRealPlayers() {
    const bot = this.bot;
    if (!bot || !bot.players) return [];
    const self = bot.username || (this.config['bot-account'] && this.config['bot-account'].username);
    return Object.keys(bot.players).filter((name) => name && name !== self);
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
    if (botState.stopped || botState.yielded) {
      log('Bot', 'Not creating bot: stopped or waiting for players');
      return;
    }
    if (this.isReconnecting) {
      log('Bot', 'Already reconnecting, skipping...');
      return;
    }

    // Cleanup previous bot properly to avoid ghost bots
    if (this.bot) {
      this.clearAllIntervals();
      log('Cleanup', 'Closing previous bot instance before reconnecting');
      this.detachAndEndBot();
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
        this.connectionTimeoutId = null;
        if (botState.connected) return;
        if (botState.stopped || botState.yielded) return;
        log('Bot', 'Connection timeout - no spawn received');
        this.detachAndEndBot();
        this.scheduleReconnect();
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
      botState.connectedAt = Date.now();
      botState.stopped = false;
      botState.yielded = false;
      botState.yieldedAt = 0;
      botState.yieldReason = '';
      botState.pingError = '';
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

      this.emit('spawn', bot);
      this.emit('status');
    });

    // Tab-list player tracking (used by player-aware mode)
    bot.on('playerJoined', (player) => {
      const name = player && player.username;
      if (!name || name === bot.username) return;
      log('Players', `+ ${name} joined the server`);
      this.emit('playerJoined', name);
    });

    bot.on('playerLeft', (player) => {
      const name = player && player.username;
      if (!name || name === bot.username) return;
      log('Players', `- ${name} left the server`);
      this.emit('playerLeft', name);
    });

    // 'kicked' fires before 'end'. Do NOT reconnect here -
    // 'end' is the single source of reconnect truth (prevents double-trigger).
    bot.on('kicked', (reason) => {
      const kickReason = typeof reason === 'object' ? JSON.stringify(reason) : String(reason);
      log('Bot', `Kicked: ${kickReason}`);
      botState.connected = false;
      botState.connectedAt = 0;
      this.clearAllIntervals();
      this.emit('status');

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

    // 'end' handles all reconnection logic for real disconnects
    bot.on('end', (reason) => {
      log('Bot', `Disconnected: ${reason || 'Unknown reason'}`);
      const wasForced = botState.forceReconnect;
      botState.connected = false;
      botState.connectedAt = 0;
      this.clearAllIntervals();
      this.spawnHandled = false;

      this.emit('end', reason || 'Unknown');
      this.emit('status');

      if (wasForced) {
        // reconnectNow() schedules the retry itself
        return;
      }

      if (reason !== 'Periodic Rejoin') {
        this.notify(cfg, 'disconnect', reason || 'Unknown');
      }

      const utils = cfg.utils || {};
      if (utils['auto-reconnect']) {
        this.scheduleReconnect();
      } else {
        log('Bot', 'Auto-reconnect is disabled - bot is now stopped');
        botState.stopped = true;
        this.emit('status');
      }
    });

    bot.on('error', (err) => {
      const msg = (err && err.message) || '';
      log('Bot', `Error: ${msg}`);
      // Auto-version ping failures can emit error without ending the main
      // connection. Retire that attempt instead of waiting the full 150s.
      if (this.bot !== bot || botState.connected || botState.stopped ||
          botState.yielded || this.isReconnecting) return;

      const utils = cfg.utils || {};
      if (utils['auto-reconnect']) {
        // Schedule first: end() may synchronously emit end or another error.
        this.scheduleReconnect();
      } else {
        this.clearBotTimeouts();
        botState.stopped = true;
        this.emit('status');
      }
      try {
        bot.end('Connection error');
      } catch (e) {
        log('Cleanup', `Error closing failed connection: ${e.message}`);
      }
    });
  }

  scheduleReconnect() {
    if (botState.stopped || botState.yielded) {
      log('Bot', 'Auto-reconnect skipped (bot stopped or waiting for players)');
      return;
    }

    // Don't stack reconnects if one is already pending
    if (this.isReconnecting) {
      log('Bot', 'Reconnect already scheduled, skipping duplicate.');
      return;
    }
    this.clearBotTimeouts();
    this.isReconnecting = true;
    botState.reconnectAttempts++;

    const delay = this.getReconnectDelay();
    log('Bot', `Reconnecting in ${Math.round(delay / 1000)}s (attempt #${botState.reconnectAttempts})`);

    this.reconnectTimeoutId = setTimeout(() => {
      this.reconnectTimeoutId = null;
      this.isReconnecting = false;
      this.createBot();
    }, delay);
    this.emit('status');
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
    if (botState.stopped || botState.yielded) return;

    this.clearAllIntervals();
    botState.connected = false;
    botState.connectedAt = 0;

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
      if (botState.stopped || botState.yielded) return;
      this.scheduleReconnect();
    }, isNetworkError ? 5000 : 10000);
  }
}

module.exports = { BotManager };
