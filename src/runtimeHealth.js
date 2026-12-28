'use strict';

// Preloaded only by the Docker supervisor. no interaction with the bot process is required.
const { botState } = require('./state');

function report() {
  if (!process.connected) return;
  process.send({
    type: 'bot-health',
    timestamp: Date.now(),
    connected: botState.connected,
    reconnectAttempts: botState.reconnectAttempts,
    stopped: botState.stopped === true,
    yielded: botState.yielded === true,
    playersKnown: botState.playersKnown === true,
    playersOnline: botState.playersOnline,
    lastPingAt: botState.lastPingAt,
    pingHealthy: !botState.pingError
  }, () => {});
}

report();
setInterval(report, 5000).unref();
