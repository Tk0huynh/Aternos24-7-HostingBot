'use strict';

/**
 * "Server online / offline" announcements that ping @everyone.
 *
 * The bot is the sensor: online when it gets into the server, offline when it
 * has been unable to get back in for offlineAfterSeconds (default 3 minutes).
 * Only changes are announced, so quick reconnects and periodic rejoins stay
 * silent. Player-aware leaves (bot leaves for a real player) are not server
 * outages and never trigger an offline announcement.
 */
const discord = require('./discord');
const { botState } = require('../state');
const { resolveDiscordSettings } = require('../discord/settings');

const DEFAULT_OFFLINE_AFTER_MS = 3 * 60 * 1000;

let last = null;          // 'online' | 'offline' | null (nothing announced yet)
let offlineTimer = null;

function address(config) {
  const { ip, port } = config.server || {};
  return port ? `${ip}:${port}` : String(ip);
}

function offlineAfterMs(config, override) {
  if (typeof override === 'number') return Math.max(0, override);
  const seconds = resolveDiscordSettings(config.discord).offlineAfterSeconds;
  return Math.max(0, seconds) * 1000;
}

function online(config) {
  if (offlineTimer) {
    clearTimeout(offlineTimer);
    offlineTimer = null;
  }
  if (botState.yielded) return;
  if (last === 'online') return;
  last = 'online';

  const mention = resolveDiscordSettings(config.discord).mentionEveryone;
  const text = `${mention ? '@everyone ' : ''}🟢 Server **ONLINE**: \`${address(config)}\``;
  void discord.announce(config.discord, text, { mentionEveryone: mention });
}

function offline(config, delayMs) {
  if (botState.yielded) return;
  if (last === 'offline' || offlineTimer) return;

  const delay = offlineAfterMs(config, delayMs);
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    if (botState.connected || botState.yielded) return;
    last = 'offline';

    const mention = resolveDiscordSettings(config.discord).mentionEveryone;
    const text = `${mention ? '@everyone ' : ''}🔴 Server **OFFLINE**: \`${address(config)}\``;
    void discord.announce(config.discord, text, { mentionEveryone: mention });
  }, delay);
}

/** Test helper. */
function reset() {
  if (offlineTimer) {
    clearTimeout(offlineTimer);
    offlineTimer = null;
  }
  last = null;
}

function getLastState() {
  return last;
}

module.exports = { online, offline, reset, getLastState };
