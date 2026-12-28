'use strict';

/**
 * Player-aware mode.
 *
 * The bot is meant to keep an empty Aternos server alive, not to take a slot
 * from real players. When a real player joins (or is already online when the
 * bot spawns) the bot leaves the server. While it is out, it pings the server
 * periodically and joins again as soon as the server has been empty for
 * `rejoin-delay` seconds.
 *
 * If the ping fails while waiting (server offline/unreachable), the bot also
 * tries to rejoin — joining wakes an offline Aternos server.
 */
const { EventEmitter } = require('events');
const { pingServer } = require('../utils/serverPing');
const { log } = require('../utils/logger');
const { botState } = require('../state');

const DEFAULTS = {
  enabled: true,
  leaveDelay: 2,
  rejoinDelay: 5,
  checkInterval: 5,
  settleTime: 5
};

class PlayerGuard extends EventEmitter {
  constructor({ config, botManager, notify, ping = pingServer, minCheckInterval = 2 }) {
    super();
    this.config = config;
    this.botManager = botManager;
    this.notify = typeof notify === 'function' ? notify : () => {};
    this.ping = ping;
    this.minCheckInterval = minCheckInterval;

    this.runtimeEnabled = this.settings().enabled;
    this.settleTimer = null;
    this.leaveTimer = null;
    this.rejoinTimer = null;
    this.watchTimer = null;
    this.yieldGen = 0;
    this.pingInFlight = false;

    this.botManager.on('spawn', () => this._onSpawn());
    this.botManager.on('end', () => this._onEnd());
    this.botManager.on('playerJoined', (name) => this._onPlayerJoined(name));
    this.botManager.on('playerLeft', (name) => this._onPlayerLeft(name));
  }

  settings() {
    const raw = (this.config.utils && this.config.utils['player-aware']) || {};
    const num = (value, fallback, min = 0) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(min, n) : fallback;
    };
    return {
      enabled: raw.enabled !== false,
      leaveDelay: num(raw['leave-delay'], DEFAULTS.leaveDelay, 0),
      rejoinDelay: num(raw['rejoin-delay'], DEFAULTS.rejoinDelay, 0),
      checkInterval: num(raw['check-interval'], DEFAULTS.checkInterval, this.minCheckInterval),
      settleTime: num(raw['settle-time'], DEFAULTS.settleTime, 0)
    };
  }

  isEnabled() {
    return this.runtimeEnabled;
  }

  _players() {
    if (!this.botManager || typeof this.botManager.getRealPlayers !== 'function') return [];
    return this.botManager.getRealPlayers();
  }

  _changed() {
    this.emit('change');
  }

  _clearSettleAndLeave() {
    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.leaveTimer) {
      clearTimeout(this.leaveTimer);
      this.leaveTimer = null;
    }
  }

  _clearWatch() {
    if (this.rejoinTimer) {
      clearTimeout(this.rejoinTimer);
      this.rejoinTimer = null;
    }
    if (this.watchTimer) {
      clearInterval(this.watchTimer);
      this.watchTimer = null;
    }
    this.yieldGen++;
    this.pingInFlight = false;
  }

  // ---------- connected phase ----------

  _onSpawn() {
    this._clearSettleAndLeave();
    botState.playersKnown = true;
    botState.playersOnline = this._players().length;
    this._changed();

    if (!this.runtimeEnabled) return;

    const { settleTime } = this.settings();
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this._checkAfterSpawn();
    }, settleTime * 1000);
  }

  _checkAfterSpawn() {
    if (!this.runtimeEnabled || botState.yielded || !this.botManager.isConnected()) return;
    const players = this._players();
    if (players.length > 0) {
      this._scheduleLeave(players[0], 'is already online');
    }
  }

  _onPlayerJoined(name) {
    if (!name) return;
    botState.playersKnown = true;
    botState.playersOnline = this._players().length;
    this.notify(this.config, 'player-join', `**${name}** joined the server`);
    this._changed();

    if (!this.runtimeEnabled) return;
    if (this.botManager.isConnected() && !botState.yielded) {
      this._scheduleLeave(name, 'joined the server');
    }
  }

  _onPlayerLeft(name) {
    if (!name) return;
    botState.playersKnown = true;
    botState.playersOnline = this._players().length;
    this.notify(this.config, 'player-leave', `**${name}** left the server`);

    if (this.leaveTimer && this._players().length === 0) {
      clearTimeout(this.leaveTimer);
      this.leaveTimer = null;
      log('PlayerAware', 'All players left before the bot disconnected - staying online');
    }
    this._changed();
  }

  _scheduleLeave(playerName, why) {
    if (!this.runtimeEnabled || botState.yielded) return;
    if (!this.botManager.isConnected() || this.leaveTimer) return;

    const { leaveDelay } = this.settings();
    log('PlayerAware', `${playerName} ${why} - bot will leave in ${leaveDelay}s if players remain`);
    this.leaveTimer = setTimeout(() => {
      this.leaveTimer = null;
      this._leaveNow();
    }, leaveDelay * 1000);
  }

  _leaveNow() {
    if (!this.runtimeEnabled || botState.yielded || !this.botManager.isConnected()) return;

    const players = this._players();
    if (players.length === 0) {
      log('PlayerAware', 'No players online anymore - bot stays connected');
      this._changed();
      return;
    }

    const names = players.join(', ');
    const reason = players.length === 1 ? `${names} is playing` : `${players.length} players are online`;
    botState.yielded = true;
    botState.yieldedAt = Date.now();
    botState.yieldReason = reason;
    botState.playersOnline = players.length;
    botState.playersKnown = true;
    botState.pingError = '';

    this._clearSettleAndLeave();
    log('PlayerAware', `Player online (${names}) - leaving the server so they can play`);
    this.notify(
      this.config,
      'yield',
      `**${names}** ${players.length === 1 ? 'is' : 'are'} online — bot left the server so they can play. It will rejoin when the server is empty.`
    );

    this.botManager.suspendForPlayers(reason);
    this._startWatching();
    this._changed();
  }

  // ---------- waiting phase (bot is out) ----------

  _startWatching() {
    this._clearWatch();
    const gen = this.yieldGen;
    const { checkInterval, rejoinDelay } = this.settings();

    this.watchTimer = setInterval(() => {
      if (gen !== this.yieldGen || !botState.yielded) return;
      void this._checkWhileWaiting(gen, rejoinDelay);
    }, checkInterval * 1000);

    // Immediate check so the panel/status has a fresh player count.
    void this._checkWhileWaiting(gen, rejoinDelay);
  }

  async _checkWhileWaiting(gen, rejoinDelay) {
    if (gen !== this.yieldGen || !botState.yielded || this.pingInFlight) return;
    this.pingInFlight = true;

    try {
      const res = await this.ping(this.config.server || {});
      if (gen !== this.yieldGen || !botState.yielded) return;

      const online = Math.max(0, Number(res && res.online) || 0);
      botState.playersOnline = online;
      botState.playersKnown = true;
      botState.lastPingAt = Date.now();
      botState.pingError = '';

      if (online > 0) {
        if (this.rejoinTimer) {
          clearTimeout(this.rejoinTimer);
          this.rejoinTimer = null;
          log('PlayerAware', `Players still online (${online}) - continuing to wait`);
        }
      } else {
        this._scheduleRejoin(gen, rejoinDelay);
      }
      this._changed();
    } catch (err) {
      if (gen !== this.yieldGen || !botState.yielded) return;
      const msg = (err && err.message) || String(err);
      botState.lastPingAt = Date.now();
      botState.pingError = msg;
      log('PlayerAware', `Server ping failed while waiting (${msg}) - will try to rejoin`);
      this._scheduleRejoin(gen, rejoinDelay);
      this._changed();
    } finally {
      if (gen === this.yieldGen) this.pingInFlight = false;
    }
  }

  _scheduleRejoin(gen, rejoinDelay) {
    if (gen !== this.yieldGen || !botState.yielded || this.rejoinTimer) return;
    log('PlayerAware', `No players online - rejoining in ${rejoinDelay}s`);
    this.rejoinTimer = setTimeout(() => {
      this.rejoinTimer = null;
      void this._rejoinNow(gen);
    }, rejoinDelay * 1000);
  }

  async _rejoinNow(gen) {
    if (gen !== this.yieldGen || !botState.yielded) return;

    // A scheduled ping is still running; wait for it instead of joining blind.
    if (this.pingInFlight) {
      this._scheduleRejoin(gen, Math.max(1, this.settings().checkInterval));
      return;
    }

    this.pingInFlight = true;
    let online = null;
    try {
      const res = await this.ping(this.config.server || {});
      online = Math.max(0, Number(res && res.online) || 0);
      botState.playersOnline = online;
      botState.playersKnown = true;
      botState.lastPingAt = Date.now();
      botState.pingError = '';
    } catch (err) {
      botState.lastPingAt = Date.now();
      botState.pingError = (err && err.message) || String(err);
      log('PlayerAware', `Final ping failed (${botState.pingError}) - trying to rejoin anyway`);
    } finally {
      if (gen === this.yieldGen) this.pingInFlight = false;
    }

    if (gen !== this.yieldGen || !botState.yielded) return;
    if (online !== null && online > 0) {
      log('PlayerAware', `Players are still online (${online}) - staying out of the server`);
      this._changed();
      return;
    }

    this._clearWatch();
    botState.yielded = false;
    botState.yieldedAt = 0;
    botState.yieldReason = '';
    botState.pingError = '';

    const { ip, port } = this.config.server || {};
    log('PlayerAware', 'Server is empty - rejoining to keep it online');
    this.notify(
      this.config,
      'rejoin',
      `Server is empty — bot is rejoining \`${ip}:${port}\` to keep it online.`
    );
    this._changed();
    this.botManager.resumeFromYield();
  }

  // ---------- external controls ----------

  /** Clear all pending timers and the yielding state (does not reconnect by itself). */
  cancelWaiting() {
    this._clearSettleAndLeave();
    this._clearWatch();
    botState.yielded = false;
    botState.yieldedAt = 0;
    botState.yieldReason = '';
    botState.pingError = '';
    this._changed();
  }

  cancelPendingLeave() {
    if (this.leaveTimer) {
      clearTimeout(this.leaveTimer);
      this.leaveTimer = null;
    }
  }

  /** Disable player-aware mode at runtime and forget the current waiting state. */
  pause() {
    this.runtimeEnabled = false;
    this.cancelWaiting();
  }

  /**
   * Turn player-aware mode on/off at runtime.
   * Turning it off while the bot is waiting for players rejoins immediately.
   */
  setEnabled(enabled) {
    enabled = !!enabled;
    if (enabled === this.runtimeEnabled) return { resumed: false, changed: false };

    this.runtimeEnabled = enabled;
    let resumed = false;

    if (!enabled) {
      this._clearSettleAndLeave();
      if (botState.yielded) {
        this.cancelWaiting();
        if (!botState.stopped) {
          log('PlayerAware', 'Player mode disabled - rejoining now');
          this.botManager.resumeFromYield();
          resumed = true;
        }
      }
    } else if (this.botManager.isConnected() && !botState.yielded) {
      const players = this._players();
      if (players.length > 0) {
        this._scheduleLeave(players[0], 'is online (player mode enabled)');
      }
    }

    this._changed();
    return { resumed, changed: true };
  }

  _onEnd() {
    // Real disconnects only. suspendForPlayers() detaches bot listeners before
    // ending the bot, so this is not called for a player-aware leave.
    this._clearSettleAndLeave();
    if (!botState.yielded) {
      botState.playersOnline = 0;
      botState.playersKnown = false;
    }
    this._changed();
  }

  shutdown() {
    this._clearSettleAndLeave();
    this._clearWatch();
  }
}

module.exports = { PlayerGuard, DEFAULTS };
