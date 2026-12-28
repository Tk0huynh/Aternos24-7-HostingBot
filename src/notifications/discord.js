'use strict';

/**
 * Discord notifications.
 *
 * Delivery order:
 *   1. Discord bot channel (via the channel sink registered by src/discord/bridge.js)
 *   2. Webhook from the DISCORD_WEBHOOK_URL environment variable (full log)
 *   3. Webhook from settings.json -> discord.webhookUrl (follows event toggles)
 *
 * Log lines are queued and sent in batches, so none are dropped when several
 * arrive at once. Server online/offline announcements are sent immediately and
 * may ping @everyone (if enabled).
 */
const http = require('http');
const https = require('https');
const { log } = require('../utils/logger');
const { resolveDiscordSettings } = require('../discord/settings');

const FLUSH_MS = 3000;          // one webhook call per 3s at most
const MAX_DESCRIPTION = 4000;   // Discord embed limit is 4096
const MAX_QUEUE = 200;          // oldest lines go first if Discord is unreachable

const queue = [];
let flushTimer = null;
let flushing = false;
let channelSink = null;

function envWebhook() {
  return (process.env.DISCORD_WEBHOOK_URL || '').trim();
}

function webhookUrl(discord) {
  return envWebhook() || (discord && discord.webhookUrl) || '';
}

function hasWebhook(discord) {
  const url = webhookUrl(discord);
  return !!url && !url.includes('YOUR_DISCORD');
}

function hasBotChannel(discord) {
  const s = resolveDiscordSettings(discord || {});
  return !!(s.enabled && s.botToken && s.logChannelId);
}

function isConfigured(discord) {
  if (envWebhook()) return true;
  if (!discord) return false;
  if (hasBotChannel(discord)) return true;
  return !!(discord.enabled && hasWebhook(discord));
}

/** Should this event type (connect, disconnect, kick, chat, ...) be logged? */
function wants(discord, type) {
  if (!isConfigured(discord)) return false;
  if (type === 'info') return true;
  // DISCORD_WEBHOOK_URL always logs everything
  if (envWebhook()) return true;

  const events = (discord && discord.events) || {};
  if (type === 'player-join' || type === 'player-leave') return events.players !== false;
  if (type === 'yield' || type === 'rejoin') return events.yield !== false;
  if (type === 'duplicate-login') return events.kick !== false;
  return !!events[type];
}

/**
 * Register the Discord bot channel sink.
 * Contract: sink({ content?, embeds?, mentionEveryone }) -> Promise<boolean>
 * Returning true means the message was delivered to a channel.
 */
function setChannelSink(fn) {
  channelSink = typeof fn === 'function' ? fn : null;
}

async function deliverToChannel(message) {
  if (!channelSink) return false;
  try {
    return (await channelSink(message)) === true;
  } catch (e) {
    log('Discord', `Channel delivery error: ${e.message}`);
    return false;
  }
}

function queueLog(discord, content, color = 0x0099ff) {
  if (!isConfigured(discord)) return;

  queue.push({ discord, content: String(content).slice(0, MAX_DESCRIPTION), color });
  if (queue.length > MAX_QUEUE) queue.shift();
  if (!flushTimer && !flushing) flushTimer = setTimeout(flush, FLUSH_MS);
}

async function flush() {
  flushTimer = null;
  if (flushing || !queue.length) return;
  flushing = true;

  try {
    while (queue.length) {
      const { discord } = queue[0];
      let description = queue[0].content;
      let color = queue[0].color;
      queue.shift();

      while (queue.length && description.length + queue[0].content.length + 1 <= MAX_DESCRIPTION) {
        const next = queue.shift();
        color = next.color;
        description += `\n${next.content}`;
      }

      const embed = {
        description: description.slice(0, MAX_DESCRIPTION),
        color,
        timestamp: new Date().toISOString(),
        footer: { text: 'Aternos AFK Bot v3' }
      };

      const delivered = await deliverToChannel({ embeds: [embed], mentionEveryone: false });
      if (!delivered) post(discord, { allowed_mentions: { parse: [] }, embeds: [embed] });
    }
  } finally {
    flushing = false;
    if (queue.length && !flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
  }
}

/** Send a log line (batched). */
function send(discord, content, color = 0x0099ff) {
  queueLog(discord, content, color);
}

/** Send a message right away; may ping @everyone when mentionEveryone is true. */
async function announce(discord, content, options = {}) {
  try {
    if (!isConfigured(discord)) return;
    const mentionEveryone = options.mentionEveryone !== false;
    const text = String(content).slice(0, 1950);

    const delivered = await deliverToChannel({ content: text, mentionEveryone });
    if (delivered) return;
    if (!hasWebhook(discord)) return;

    post(discord, {
      content: text,
      allowed_mentions: { parse: mentionEveryone ? ['everyone'] : [] }
    });
  } catch (e) {
    log('Discord', `Announce error: ${e.message}`);
  }
}

/**
 * Low-level webhook request used by the logger, announcements and the
 * webhook-only status panel. Resolves with { statusCode, body }.
 *
 * POST  <webhookUrl>?wait=true            -> create a message (returns it)
 * PATCH <webhookUrl>/messages/<id>        -> edit a message created by this webhook
 */
function buildWebhookRequestUrl(discord, { messageId = null, wait = false } = {}) {
  const raw = webhookUrl(discord);
  if (!raw) throw new Error('No webhook URL configured');

  const url = new URL(raw);
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (messageId) {
    url.pathname += `/messages/${encodeURIComponent(messageId)}`;
  }
  if (wait) url.searchParams.set('wait', 'true');
  return url;
}

function requestWebhook(discord, { method = 'POST', messageId = null, wait = false, body = null } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = buildWebhookRequestUrl(discord, { messageId, wait });
    } catch (e) {
      reject(e);
      return;
    }

    const protocol = url.protocol === 'https:' ? https : http;
    const payload = body == null ? null : JSON.stringify(body);
    const options = {
      method,
      headers: payload == null
        ? {}
        : {
            'Content-Type': 'application/json',
            // Buffer.byteLength handles non-ASCII (e.g. usernames with accents/emoji)
            'Content-Length': Buffer.byteLength(payload, 'utf8')
          }
    };

    const req = protocol.request(url, options, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 1024 * 1024) chunks.push(chunk);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (e) {
            data = text;
          }
        }
        resolve({ statusCode: res.statusCode, body: data });
      });
    });

    req.setTimeout(15000, () => req.destroy(new Error('Webhook request timed out')));
    req.on('error', reject);
    if (payload != null) req.write(payload);
    req.end();
  });
}

function webhookErrorDetail(response) {
  if (!response || !response.body) return '';
  if (typeof response.body === 'string') return response.body.slice(0, 200);
  return response.body.message || response.body.error || '';
}

function post(discord, message) {
  if (!hasWebhook(discord)) return;
  try {
    const body = {
      username: discord.username || 'AFK Bot',
      ...message
    };
    requestWebhook(discord, { method: 'POST', body })
      .then((res) => {
        if (res.statusCode >= 300) {
          const detail = webhookErrorDetail(res);
          log('Discord', `Webhook rejected the message (HTTP ${res.statusCode}${detail ? `: ${detail}` : ''})`);
        }
      })
      .catch((e) => log('Discord', `Error sending webhook: ${e.message}`));
  } catch (e) {
    log('Discord', `Webhook build error: ${e.message}`);
  }
}

module.exports = {
  send,
  announce,
  wants,
  isConfigured,
  setChannelSink,
  hasWebhook,
  webhookUrl,
  requestWebhook
};
