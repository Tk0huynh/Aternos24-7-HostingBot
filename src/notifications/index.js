'use strict';

/**
 * Notification dispatcher - routes events to Discord and/or Telegram
 * based on the event flags configured in settings.json.
 *
 * Event types: connect, disconnect, kick, error, info, yield, rejoin,
 *              player-join, player-leave, duplicate-login
 */
const discord = require('./discord');
const telegram = require('./telegram');
const serverStatus = require('./serverStatus');
const { log } = require('../utils/logger');

const COLORS = {
  connect: 0x4ade80,
  disconnect: 0xf87171,
  kick: 0xff0000,
  error: 0xfbbf24,
  info: 0x3b82f6,
  yield: 0xf59e0b,
  rejoin: 0x22c55e,
  'player-join': 0x60a5fa,
  'player-leave': 0x94a3b8,
  'duplicate-login': 0xff0000
};

const ICONS = {
  connect: '[+]',
  disconnect: '[-]',
  kick: '[!]',
  error: '[x]',
  info: '[i]',
  yield: '[~]',
  rejoin: '[>]',
  'player-join': '[+]',
  'player-leave': '[-]',
  'duplicate-login': '[!]'
};

const LABELS = {
  connect: 'CONNECT',
  disconnect: 'DISCONNECT',
  kick: 'KICK',
  error: 'ERROR',
  info: 'INFO',
  yield: 'BOT LEFT — PLAYER ONLINE',
  rejoin: 'BOT REJOINING — SERVER EMPTY',
  'player-join': 'PLAYER JOINED',
  'player-leave': 'PLAYER LEFT',
  'duplicate-login': 'DUPLICATE LOGIN'
};

/**
 * @param {object} config - live config object (reads discord/telegram sections each call)
 * @param {string} type   - event type
 * @param {string} message - human readable message (markdown allowed for Discord)
 */
function notify(config, type, message) {
  const icon = ICONS[type] || ICONS.info;
  const label = LABELS[type] || String(type).toUpperCase();
  const text = `${icon} **${label}**: ${message}`;

  // Server online/offline announcements (@everyone)
  if (type === 'connect') serverStatus.online(config);
  if (type === 'disconnect') serverStatus.offline(config);

  // Discord
  if (discord.wants(config.discord, type)) {
    try {
      discord.send(config.discord, text, COLORS[type] || COLORS.info);
    } catch (e) {
      log('Notifications', `Discord error: ${e.message}`);
    }
  }

  // Telegram
  const tEvents = (config.telegram && config.telegram.events) || {};
  if (type === 'info' || tEvents[type]) {
    const tgText = text.replace(/\*\*/g, '').replace(/`/g, '');
    try {
      telegram.send(config.telegram, tgText);
    } catch (e) {
      log('Notifications', `Telegram error: ${e.message}`);
    }
  }
}

module.exports = { notify, COLORS };
