'use strict';

/**
 * Lightweight Server List Ping (SLP) used while the bot is intentionally
 * offline (player-aware mode) to see whether the server is empty again.
 */
const { ping } = require('minecraft-protocol');

const DEFAULT_TIMEOUT_MS = 12000;
const DEFAULT_NO_PONG_TIMEOUT_MS = 5000;

async function pingServer(server = {}, options = {}) {
  const host = server.ip;
  if (!host) throw new Error('Server IP is not configured');
  const port = Number(server.port) || 25565;

  const request = {
    host,
    port,
    closeTimeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
    noPongTimeout: options.noPongTimeoutMs || DEFAULT_NO_PONG_TIMEOUT_MS
  };

  const version = server.version && String(server.version).trim();
  if (version) request.version = version;

  const response = await ping(request);
  const players = (response && response.players) || {};
  const sample = Array.isArray(players.sample)
    ? players.sample.map((p) => p && p.name).filter(Boolean)
    : [];

  return {
    online: Math.max(0, Number(players.online) || 0),
    max: Math.max(0, Number(players.max) || 0),
    sample,
    version: (response && response.version && response.version.name) || ''
  };
}

module.exports = { pingServer };
