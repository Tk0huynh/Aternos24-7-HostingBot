'use strict';

/**
 * Discord webhook notifications (no external dependencies).
 *
 * The webhook comes from the DISCORD_WEBHOOK_URL variable (full log: every
 * event and chat line) or from settings.json -> discord.webhookUrl (follows
 * the event toggles). Lines are queued and sent in batches, so none are
 * dropped when several arrive at once.
 */
const http = require('http');
const https = require('https');
const { log } = require('../utils/logger');

const FLUSH_MS = 3000;          // one webhook call per 3s at most
const MAX_DESCRIPTION = 4000;   // Discord embed limit is 4096
const MAX_QUEUE = 200;          // oldest lines go first if Discord is unreachable

const queue = [];
let timer = null;

function envWebhook() {
  return (process.env.DISCORD_WEBHOOK_URL || '').trim();
}

function webhookUrl(discord) {
  return envWebhook() || (discord && discord.webhookUrl) || '';
}

function isConfigured(discord) {
  if (envWebhook()) return true;
  return !!(discord && discord.enabled && discord.webhookUrl && !discord.webhookUrl.includes('YOUR_DISCORD'));
}

/** Should this event type (connect, disconnect, kick, chat, ...) be logged? */
function wants(discord, type) {
  if (!isConfigured(discord)) return false;
  if (envWebhook() || type === 'info') return true;
  return !!(discord.events && discord.events[type]);
}

function send(discord, content, color = 0x0099ff) {
  if (!isConfigured(discord)) return;

  queue.push({ discord, content: String(content).slice(0, MAX_DESCRIPTION), color });
  if (queue.length > MAX_QUEUE) queue.shift();
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
}

function flush() {
  timer = null;
  if (!queue.length) return;

  const { discord } = queue[0];
  let description = queue[0].content;
  let { color } = queue.shift();
  while (queue.length && description.length + queue[0].content.length + 1 <= MAX_DESCRIPTION) {
    color = queue[0].color;
    description += `\n${queue.shift().content}`;
  }

  post(discord, {
    // Log lines (including player chat) must never ping anyone
    allowed_mentions: { parse: [] },
    embeds: [{
      description,
      color,
      timestamp: new Date().toISOString(),
      footer: { text: 'Aternos AFK Bot v3' }
    }]
  });
  if (queue.length) timer = setTimeout(flush, FLUSH_MS);
}

/** Send a message right away that is allowed to ping @everyone. */
function announce(discord, content) {
  if (!isConfigured(discord)) return;
  post(discord, { content, allowed_mentions: { parse: ['everyone'] } });
}

function post(discord, message) {
  try {
    const url = new URL(webhookUrl(discord));
    const protocol = url.protocol === 'https:' ? https : http;

    const payload = JSON.stringify({
      username: discord.username || 'AFK Bot',
      ...message
    });

    const options = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Buffer.byteLength handles non-ASCII (e.g. usernames with accents/emoji)
        'Content-Length': Buffer.byteLength(payload, 'utf8')
      }
    };

    const req = protocol.request(url, options, (res) => {
      res.resume();
      if (res.statusCode >= 300) log('Discord', `Webhook rejected the message (HTTP ${res.statusCode})`);
    });
    req.on('error', (e) => log('Discord', `Error sending webhook: ${e.message}`));
    req.write(payload);
    req.end();
  } catch (e) {
    log('Discord', `Webhook build error: ${e.message}`);
  }
}

module.exports = { send, announce, wants, isConfigured };
