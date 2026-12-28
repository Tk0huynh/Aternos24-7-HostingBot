'use strict';

// Preloaded only by the Docker supervisor. no interaction with the bot process is required.
const { botState } = require('./state');

function report() {
  if (!process.connected) return;
  process.send({
    type: 'bot-health',
    timestamp: Date.now(),
    connected: botState.connected,
    reconnectAttempts: botState.reconnectAttempts
  }, () => {});
}

report();
setInterval(report, 5000).unref();
