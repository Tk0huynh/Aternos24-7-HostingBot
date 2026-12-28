'use strict';

/**
 * Resolve Discord settings from environment variables first, then
 * settings.json. A single channel can be used for both logs and the panel by
 * setting only one channel ID (or the optional `channelId`).
 */
function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveDiscordSettings(discord = {}) {
  const d = discord || {};
  const env = process.env;

  const botToken = clean(env.DISCORD_BOT_TOKEN) || clean(d.botToken);
  const guildId = clean(env.DISCORD_GUILD_ID) || clean(d.guildId);

  // Env vars override settings.json. A single shared channel (or only one of
  // the two channel IDs) is used for both purposes.
  const envShared = clean(env.DISCORD_CHANNEL_ID);
  const envLog = clean(env.DISCORD_LOG_CHANNEL_ID);
  const envControl = clean(env.DISCORD_CONTROL_CHANNEL_ID);
  const settingShared = clean(d.channelId);
  const settingLog = clean(d.logChannelId);
  const settingControl = clean(d.controlChannelId);

  let logChannelId =
    envLog || envShared || settingLog || settingShared || envControl || settingControl;
  let controlChannelId =
    envControl || envShared || settingControl || settingShared || envLog || settingLog;
  logChannelId = logChannelId || controlChannelId;
  controlChannelId = controlChannelId || logChannelId;

  const adminUserIds = (Array.isArray(d.adminUserIds) ? d.adminUserIds : [])
    .map((id) => String(id).trim())
    .filter(Boolean);

  const textCommandsEnv = clean(env.DISCORD_TEXT_COMMANDS).toLowerCase();
  const textCommands = textCommandsEnv
    ? ['1', 'true', 'yes', 'on'].includes(textCommandsEnv)
    : d.textCommands === true;

  const offlineAfter = Number(d.offlineAfterSeconds);

  return {
    enabled: d.enabled !== false,
    botToken,
    guildId,
    logChannelId,
    controlChannelId,
    adminUserIds,
    textCommands,
    mentionEveryone: d.mentionEveryone !== false,
    offlineAfterSeconds:
      Number.isFinite(offlineAfter) && offlineAfter >= 0 ? offlineAfter : 180
  };
}

module.exports = { resolveDiscordSettings };
