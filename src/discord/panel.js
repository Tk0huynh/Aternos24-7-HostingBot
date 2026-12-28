'use strict';

/**
 * Pure builder for the Discord control panel. Keeping it separate from the
 * gateway client makes it easy to test without a Discord connection.
 */
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');

const CUSTOM_IDS = {
  connect: 'afk:connect',
  disconnect: 'afk:disconnect',
  reconnect: 'afk:reconnect',
  chat: 'afk:chat',
  command: 'afk:command',
  status: 'afk:status',
  help: 'afk:help',
  playerMode: 'afk:playermode',
  modalChat: 'afk:modal:chat',
  modalCommand: 'afk:modal:command'
};

const PANEL_TITLE = 'Aternos AFK Bot — Control Panel';
const PANEL_FOOTER = 'Aternos AFK Bot • Control Panel';

function panelState(st) {
  if (st.connected) {
    return { color: 0x22c55e, status: '🟢 Online', process: '▶️ Connected' };
  }
  if (st.yielded) {
    return {
      color: 0xf59e0b,
      status: '🟡 Waiting for players',
      process: '⏸️ Waiting for empty server'
    };
  }
  if (st.stopped) {
    return { color: 0xef4444, status: '🔴 Stopped', process: '⏹️ Stopped' };
  }
  return {
    color: 0xf59e0b,
    status: '🟠 Connecting…',
    process: '🔄 Connecting / retrying'
  };
}

function buildPanelPayload(st) {
  const state = panelState(st);

  let timeName = 'Connected since';
  let timeValue = '—';
  if (st.connected && st.connectedAt) {
    timeValue = `<t:${Math.floor(st.connectedAt / 1000)}:R>`;
  } else if (st.yielded && st.yieldedAt) {
    timeName = 'Waiting since';
    timeValue = `<t:${Math.floor(st.yieldedAt / 1000)}:R>`;
  }

  const fields = [
    { name: 'Status', value: state.status, inline: true },
    { name: 'Bot', value: state.process, inline: true },
    {
      name: 'Players online',
      value: st.playersKnown ? String(st.playersOnline) : '—',
      inline: true
    },
    { name: 'Server', value: `\`${st.server}\``, inline: true },
    { name: timeName, value: timeValue, inline: true },
    { name: 'Reconnects', value: String(st.reconnectAttempts || 0), inline: true },
    {
      name: 'Player mode',
      value: st.playerMode
        ? '✅ ON — leaves when a player joins, rejoins when the server is empty'
        : '⛔ OFF — stays online even when players are in the server',
      inline: false
    }
  ];

  const embed = new EmbedBuilder()
    .setTitle(PANEL_TITLE)
    .setColor(state.color)
    .addFields(fields)
    .setFooter({ text: `${PANEL_FOOTER} • /bot help` })
    .setTimestamp(new Date());

  const description = [];
  if (st.yielded) {
    description.push(`⏳ ${st.note || 'Waiting for players to leave. The bot will rejoin automatically when the server is empty.'}`);
  } else if (!st.connected && !st.stopped && st.note) {
    description.push(`🔄 ${st.note}`);
  }
  if (description.length) embed.setDescription(description.join('\n'));

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CUSTOM_IDS.connect)
      .setLabel(st.yielded ? 'Join now' : 'Connect')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!st.canConnect),
    new ButtonBuilder()
      .setCustomId(CUSTOM_IDS.disconnect)
      .setLabel('Disconnect')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!st.canDisconnect),
    new ButtonBuilder()
      .setCustomId(CUSTOM_IDS.reconnect)
      .setLabel('Reconnect')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!st.canReconnect)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CUSTOM_IDS.chat)
      .setLabel('Chat')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CUSTOM_IDS.command)
      .setLabel('Command')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CUSTOM_IDS.status)
      .setLabel('Status')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(CUSTOM_IDS.help)
      .setLabel('Help')
      .setStyle(ButtonStyle.Secondary)
  );

  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CUSTOM_IDS.playerMode)
      .setLabel(`Player mode: ${st.playerMode ? 'ON' : 'OFF'}`)
      .setStyle(st.playerMode ? ButtonStyle.Success : ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    components: [row1, row2, row3],
    allowedMentions: { parse: [] }
  };
}

module.exports = {
  CUSTOM_IDS,
  PANEL_TITLE,
  PANEL_FOOTER,
  panelState,
  buildPanelPayload
};
