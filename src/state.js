'use strict';

/**
 * Central bot state shared across subsystems.
 */
const botState = {
  connected: false,
  username: null,
  startTime: Date.now(),
  lastActivity: Date.now(),

  // Reconnection bookkeeping
  reconnectAttempts: 0,
  forceReconnect: false,
  wasThrottled: false,
  wasDuplicateLogin: false,
  duplicateLoginKicks: 0
};

module.exports = { botState };
