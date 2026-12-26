'use strict';

/**
 * "Server online / offline" announcements that ping @everyone.
 *
 * The bot is the sensor: online when it gets into the server, offline when it
 * has been unable to get back in for OFFLINE_AFTER_MS. Only changes are
 * announced, so quick reconnects and rejoins stay silent.
 */
const discord = require('./discord');
const { botState } = require('../state');

const OFFLINE_AFTER_MS = 3 * 60 * 1000;

let last = null;          // 'online' | 'offline' | null (nothing announced yet)
let offlineTimer = null;

function address(config) {
  const { ip, port } = config.server || {};
  return port ? `${ip}:${port}` : String(ip);
}

function online(config) {
  clearTimeout(offlineTimer);
  offlineTimer = null;
  if (last === 'online') return;
  last = 'online';
  discord.announce(config.discord, `@everyone 🟢 Server **ONLINE**: \`${address(config)}\``);
}

function offline(config, delayMs = OFFLINE_AFTER_MS) {
  if (last === 'offline' || offlineTimer) return;
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    if (botState.manualStop || botState.connected) return;
    last = 'offline';
    discord.announce(config.discord, `@everyone 🔴 Server **OFFLINE**: \`${address(config)}\``);
  }, delayMs);
}

module.exports = { online, offline };
