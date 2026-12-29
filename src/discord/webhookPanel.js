'use strict';

/**
 * Webhook-only live status panel.
 *
 * For users who only have Discord webhooks (no bot token): Discord webhooks
 * cannot receive button clicks or slash commands, but they CAN create and
 * later edit their own messages. This module posts one status embed through
 * the dedicated PANEL webhook (DISCORD_PANEL_WEBHOOK_URL / panelWebhookUrl)
 * and keeps editing that same message whenever the bot state changes.
 * Logs and server online/offline announcements use the separate STATUS webhook
 * (DISCORD_STATUS_WEBHOOK_URL / statusWebhookUrl), so channels stay clean.
 * Controls stay in the console (connect / disconnect / playermode on|off ...).
 *
 * The message ID is remembered under BOT_DATA_DIR (data/ locally). Docker
 * mounts that directory on a persistent volume so replacements reuse the panel.
 * If the saved message was deleted, a new panel is posted automatically.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { log } = require('../utils/logger');
const { buildPanelPayload } = require('./panel');
const discordNotify = require('../notifications/discord');

const DEFAULT_STATE_PATH = path.join(
  process.env.BOT_DATA_DIR || path.join(__dirname, '..', '..', 'data'),
  '.webhook-panel.json'
);
const MIN_UPDATE_INTERVAL_MS = 2000;
const WEBHOOK_FOOTER = 'Aternos AFK Bot • Webhook Panel (read-only)';
const WEBHOOK_CONTROLS =
  'Incoming webhooks cannot receive button clicks. Control the bot from the console: ' +
  '`connect`, `disconnect`, `reconnect`, `playermode on|off`, `say <text>`, `cmd <command>`. ' +
  'Add a Discord bot token if you want interactive buttons.';

function hashWebhook(url) {
  return crypto.createHash('sha256').update(String(url || '')).digest('hex').slice(0, 24);
}

/** Build the read-only panel embed from the same status data as the bot panel. */
function buildWebhookEmbed(st) {
  const payload = buildPanelPayload(st);
  const embed = payload.embeds[0];

  embed.setFooter({ text: WEBHOOK_FOOTER });
  embed.addFields({ name: 'Webhook mode (no buttons)', value: WEBHOOK_CONTROLS, inline: false });
  return embed.toJSON();
}

function createWebhookPanel({ config, control, statePath = DEFAULT_STATE_PATH }) {
  const discord = (config && config.discord) || {};

  let started = false;
  let stopped = false;
  let messageId = null;
  let timer = null;
  let updating = false;
  let pending = false;
  let pendingForce = false;
  let lastFingerprint = '';
  let lastAttemptAt = 0;

  const webhookHash = hashWebhook(discordNotify.webhookUrl(discord, 'panel'));

  function isWanted() {
    if (!discordNotify.isPanelConfigured(discord)) return false;
    return discord.webhookPanel !== false;
  }

  function loadState() {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (raw && raw.hash === webhookHash && raw.messageId) return String(raw.messageId);
    } catch (err) {
      // No state yet, corrupt file or path not readable - start fresh.
    }
    return null;
  }

  function saveState(id) {
    const temporaryPath = `${statePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        temporaryPath,
        JSON.stringify({ hash: webhookHash, messageId: String(id), updatedAt: new Date().toISOString() }, null, 2),
        { mode: 0o600 }
      );
      fs.renameSync(temporaryPath, statePath);
    } catch (err) {
      try { fs.unlinkSync(temporaryPath); } catch { /* No temporary file to remove. */ }
      log('Discord', `Could not save webhook panel state (${statePath}): ${err.message}`);
    }
  }

  function fingerprint(st) {
    return JSON.stringify([
      st.connected,
      st.yielded,
      st.stopped,
      st.playerMode,
      st.playersOnline,
      st.playersKnown,
      st.reconnectAttempts,
      st.yieldReason,
      st.pingError,
      st.note,
      st.server,
      st.connectedAt,
      st.yieldedAt,
      st.canConnect,
      st.canDisconnect,
      st.canReconnect
    ]);
  }

  function isUnknownMessage(res) {
    if (!res) return false;
    if (res.statusCode === 404) return true;
    return !!(res.body && typeof res.body === 'object' && res.body.code === 10008);
  }

  function errorDetail(res) {
    if (!res || !res.body) return '';
    if (typeof res.body === 'string') return res.body.slice(0, 200);
    return res.body.message || res.body.error || '';
  }

  async function render(force = false) {
    if (!started || stopped) return;
    if (updating) {
      pending = true;
      pendingForce = pendingForce || force;
      return;
    }

    const now = Date.now();
    if (!force && now - lastAttemptAt < MIN_UPDATE_INTERVAL_MS) {
      const wait = MIN_UPDATE_INTERVAL_MS - (now - lastAttemptAt) + 50;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void render(false);
      }, wait);
      return;
    }

    const st = control.status();
    const fp = fingerprint(st);
    if (!force && messageId && fp === lastFingerprint) return;

    updating = true;
    lastAttemptAt = now;

    try {
      const embed = buildWebhookEmbed(st);

      if (messageId) {
        const editRes = await discordNotify.requestWebhook(discord, {
          purpose: 'panel',
          method: 'PATCH',
          messageId,
          body: { embeds: [embed], allowed_mentions: { parse: [] } }
        });

        if (isUnknownMessage(editRes)) {
          log('Discord', 'Saved webhook panel message no longer exists - posting a new one.');
          messageId = null;
        } else if (editRes.statusCode >= 300) {
          const detail = errorDetail(editRes);
          throw new Error(`HTTP ${editRes.statusCode}${detail ? `: ${detail}` : ''}`);
        } else {
          lastFingerprint = fp;
          return;
        }
      }

      // First run, deleted panel, or changed webhook URL: create the message.
      const createRes = await discordNotify.requestWebhook(discord, {
        purpose: 'panel',
        method: 'POST',
        wait: true,
        body: {
          username: discord.username || 'AFK Bot',
          embeds: [embed],
          allowed_mentions: { parse: [] }
        }
      });

      if (createRes.statusCode >= 300) {
        const detail = errorDetail(createRes);
        throw new Error(`HTTP ${createRes.statusCode}${detail ? `: ${detail}` : ''}`);
      }

      const newId = createRes.body && createRes.body.id ? String(createRes.body.id) : null;
      if (newId) {
        messageId = newId;
        saveState(newId);
        log('Discord', 'Webhook status panel posted (read-only; buttons need a bot token).');
      } else {
        log('Discord', 'Webhook panel posted but Discord returned no message ID; edits will not be possible.');
      }
      lastFingerprint = fp;
    } catch (err) {
      log('Discord', `Webhook panel update failed: ${err.message}`);
    } finally {
      updating = false;
      if (pending && !stopped) {
        const nextForce = pendingForce;
        pending = false;
        pendingForce = false;
        schedule(nextForce);
      }
    }
  }

  function schedule(force = false) {
    if (!started || stopped) return;
    if (updating) {
      pending = true;
      pendingForce = pendingForce || force;
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void render(force);
    }, force ? 50 : 700);
  }

  async function init() {
    if (!isWanted()) {
      if (discordNotify.isPanelConfigured(discord) && discord.webhookPanel === false) {
        log('Discord', 'Webhook status panel disabled (discord.webhookPanel=false).');
      }
      return;
    }

    started = true;
    stopped = false;
    messageId = loadState();
    control.onChange(() => schedule(false));

    log('Discord', messageId
      ? `Webhook panel: updating saved status message ${messageId}`
      : 'Webhook panel: posting a new status panel');
    await render(true);
  }

  function stop() {
    stopped = true;
    started = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function getMessageId() {
    return messageId;
  }

  return { init, stop, isWanted, getMessageId };
}

module.exports = { createWebhookPanel, buildWebhookEmbed, hashWebhook, DEFAULT_STATE_PATH };
