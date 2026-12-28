'use strict';

/**
 * Central bot state shared across subsystems.
 */
const botState = {
  connected: false,
  username: null,
  startTime: Date.now(),
  lastActivity: Date.now(),
  connectedAt: 0,

  // Control / player-aware state
  stopped: false,          // true after Disconnect, or when auto-reconnect is off and offline
  yielded: false,          // true while the bot stays out for online players
  yieldedAt: 0,
  yieldReason: '',
  playersOnline: 0,
  playersKnown: false,
  lastPingAt: 0,
  pingError: '',

  // Reconnection bookkeeping
  reconnectAttempts: 0,
  forceReconnect: false,
  wasThrottled: false,
  wasDuplicateLogin: false,
  duplicateLoginKicks: 0
};

module.exports = { botState };
