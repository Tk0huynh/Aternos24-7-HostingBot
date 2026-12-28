'use strict';

/**
 * Discord bot bridge:
 *   - posts a live, pinned control panel in the control channel
 *   - handles panel buttons, modals, `/bot ...` slash commands and (optional)
 *     `!` text commands in the control channel
 *   - delivers log embeds and server online/offline announcements to the log
 *     channel through the channel sink registered in notifications/discord.js
 *
 * Everything here is optional: without a bot token the Minecraft bot keeps
 * running and webhook logging still works.
 */
const {
  Client,
  GatewayIntentBits,
  Partials,
  Events,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  SlashCommandBuilder,
  REST,
  Routes,
  MessageFlags,
  PermissionFlagsBits
} = require('discord.js');

const { resolveDiscordSettings } = require('./settings');
const { buildPanelPayload, CUSTOM_IDS, PANEL_TITLE } = require('./panel');
const { log } = require('../utils/logger');
const webhookDiscord = require('../notifications/discord');

const PERMISSION_DENIED =
  'You need the **Manage Server** permission (or be the server owner / listed in `adminUserIds`) to control the bot.';

function createDiscordBridge({ config, control }) {
  const settings = resolveDiscordSettings(config.discord);

  let client = null;
  let ready = false;
  let stopped = false;
  let logChannel = null;
  let controlChannel = null;
  let panelMessage = null;
  let lastPanelFingerprint = '';

  let panelTimer = null;
  let panelPending = false;
  let panelPendingForce = false;
  let panelUpdating = false;

  // ---------- helpers ----------

  function replyPayload(content) {
    return { content: String(content || '').slice(0, 1900), allowedMentions: { parse: [] } };
  }

  function canControl({ userId, memberPermissions, guildOwnerId }) {
    if (settings.adminUserIds.length) {
      return settings.adminUserIds.includes(String(userId));
    }
    if (guildOwnerId && String(guildOwnerId) === String(userId)) return true;
    return !!(memberPermissions && typeof memberPermissions.has === 'function' &&
      memberPermissions.has(PermissionFlagsBits.ManageGuild));
  }

  function memberCanControl(interaction) {
    return canControl({
      userId: interaction.user ? interaction.user.id : '',
      memberPermissions: interaction.memberPermissions,
      guildOwnerId: interaction.guild ? interaction.guild.ownerId : ''
    });
  }

  function memberCanControlMessage(message) {
    return canControl({
      userId: message.author ? message.author.id : '',
      memberPermissions: message.member ? message.member.permissions : null,
      guildOwnerId: message.guild ? message.guild.ownerId : ''
    });
  }

  function helpText() {
    const parts = [control.helpText()];
    if (settings.textCommands) {
      parts.push(
        '**Text commands (control channel):** `!connect`, `!disconnect`, `!reconnect`, `!status`, `!say <text>`, `!cmd <cmd>`, `!playermode [on|off]`, `!panel`, `!help`'
      );
    }
    return parts.join('\n');
  }

  function runAction(action, arg) {
    switch (action) {
      case 'connect':
        return control.connect();
      case 'disconnect':
        return control.disconnect();
      case 'reconnect':
        return control.reconnect();
      case 'status':
        return { success: true, msg: control.statusText(true) };
      case 'help':
        return { success: true, msg: helpText() };
      case 'chat':
        return control.chat(arg);
      case 'command':
        return control.command(arg);
      case 'player-mode': {
        const value = String(arg == null ? '' : arg).trim().toLowerCase();
        if (['on', 'true', '1', 'yes', 'enable', 'enabled'].includes(value)) {
          return control.setPlayerMode(true);
        }
        if (['off', 'false', '0', 'no', 'disable', 'disabled'].includes(value)) {
          return control.setPlayerMode(false);
        }
        return control.togglePlayerMode();
      }
      default:
        return { success: false, msg: 'Unknown action.' };
    }
  }

  // ---------- channel sink (logs + announcements) ----------

  async function sendToLogChannel(message) {
    if (!ready || !logChannel || stopped) return false;
    const payload = {
      allowedMentions: {
        parse: message && message.mentionEveryone ? ['everyone'] : []
      }
    };
    if (message && message.content) payload.content = String(message.content).slice(0, 2000);
    if (message && Array.isArray(message.embeds) && message.embeds.length) {
      payload.embeds = message.embeds.slice(0, 10);
    }
    try {
      await logChannel.send(payload);
      return true;
    } catch (err) {
      log('Discord', `Log channel send failed: ${err.message}`);
      return false;
    }
  }

  // ---------- control panel ----------

  function schedulePanelUpdate(force = false) {
    if (panelUpdating) {
      panelPending = true;
      panelPendingForce = panelPendingForce || force;
      return;
    }
    if (!ready || !controlChannel || stopped) return;
    if (force) panelPendingForce = true;
    if (panelTimer) clearTimeout(panelTimer);
    panelTimer = setTimeout(() => {
      panelTimer = null;
      const shouldForce = panelPendingForce;
      panelPendingForce = false;
      void postOrUpdatePanel(shouldForce);
    }, force ? 50 : 700);
  }

  function isOwnPanel(msg) {
    return !!(
      msg &&
      client &&
      client.user &&
      msg.author &&
      msg.author.id === client.user.id &&
      Array.isArray(msg.embeds) &&
      msg.embeds.some((e) => e && e.title === PANEL_TITLE) &&
      Array.isArray(msg.components) &&
      msg.components.length > 0
    );
  }

  async function findExistingPanel() {
    if (!controlChannel) return null;
    try {
      const pinned = await controlChannel.messages.fetchPinned();
      const found = pinned.find(isOwnPanel);
      if (found) return found;
    } catch (err) {
      // Pinning / fetching pinned messages needs Manage Messages - ignore.
    }
    try {
      const recent = await controlChannel.messages.fetch({ limit: 100 });
      return recent.find(isOwnPanel) || null;
    } catch (err) {
      log('Discord', `Could not read control channel history: ${err.message}`);
      return null;
    }
  }

  async function pinPanel(msg) {
    try {
      await msg.pin('Aternos AFK Bot control panel');
    } catch (err) {
      // Missing Manage Messages permission is fine; the panel still works.
    }
  }

  async function postOrUpdatePanel(force = false) {
    if (!ready || !controlChannel || stopped) return;
    if (panelUpdating) {
      panelPending = true;
      panelPendingForce = panelPendingForce || force;
      return;
    }
    panelUpdating = true;

    try {
      const st = control.status();
      const fingerprint = JSON.stringify([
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

      if (!force && panelMessage && fingerprint === lastPanelFingerprint) return;

      const payload = buildPanelPayload(st);

      if (!panelMessage) panelMessage = await findExistingPanel();

      if (panelMessage) {
        try {
          await panelMessage.edit(payload);
        } catch (err) {
          if (err && (err.code === 10008 || err.status === 404)) {
            panelMessage = null;
            panelMessage = await controlChannel.send(payload);
            await pinPanel(panelMessage);
          } else {
            throw err;
          }
        }
      } else {
        panelMessage = await controlChannel.send(payload);
        await pinPanel(panelMessage);
      }

      lastPanelFingerprint = fingerprint;
    } catch (err) {
      log('Discord', `Control panel update failed: ${err.message}`);
    } finally {
      panelUpdating = false;
      if (panelPending && ready && controlChannel && !stopped) {
        const nextForce = panelPendingForce;
        panelPending = false;
        panelPendingForce = false;
        void postOrUpdatePanel(nextForce);
      }
    }
  }

  // ---------- interactions ----------

  async function handleButton(interaction) {
    const id = interaction.customId;
    if (!id || !id.startsWith('afk:')) return;

    if (settings.controlChannelId && interaction.channelId !== settings.controlChannelId) {
      return interaction.reply(replyWithFlags('This control panel is not active in this channel.'));
    }
    if (!memberCanControl(interaction)) {
      return interaction.reply(replyWithFlags(PERMISSION_DENIED));
    }

    if (id === CUSTOM_IDS.chat || id === CUSTOM_IDS.command) {
      if (!control.status().connected) {
        return interaction.reply(replyWithFlags('Bot is not connected to the Minecraft server.'));
      }
      const isChat = id === CUSTOM_IDS.chat;
      const modal = new ModalBuilder()
        .setCustomId(isChat ? CUSTOM_IDS.modalChat : CUSTOM_IDS.modalCommand)
        .setTitle(isChat ? 'Send Minecraft chat' : 'Send Minecraft command');
      const input = new TextInputBuilder()
        .setCustomId('text')
        .setLabel(isChat ? 'Chat message' : 'Command (e.g. /list)')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(isChat ? 250 : 200);
      modal.addComponents(new ActionRowBuilder().addComponents(input));
      await interaction.showModal(modal);
      return;
    }

    const actionMap = {
      [CUSTOM_IDS.connect]: 'connect',
      [CUSTOM_IDS.disconnect]: 'disconnect',
      [CUSTOM_IDS.reconnect]: 'reconnect',
      [CUSTOM_IDS.status]: 'status',
      [CUSTOM_IDS.help]: 'help',
      [CUSTOM_IDS.playerMode]: 'player-mode'
    };
    const action = actionMap[id];
    if (!action) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let res;
    try {
      res = runAction(action);
    } catch (err) {
      res = { success: false, msg: `❌ ${err.message}` };
    }
    await interaction.editReply(replyPayload(res.msg));
    schedulePanelUpdate(false);
  }

  async function handleModal(interaction) {
    const isChat = interaction.customId === CUSTOM_IDS.modalChat;
    const isCommand = interaction.customId === CUSTOM_IDS.modalCommand;
    if (!isChat && !isCommand) return;

    if (!memberCanControl(interaction)) {
      return interaction.reply(replyWithFlags(PERMISSION_DENIED));
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let value = '';
    try {
      value = interaction.fields.getTextInputValue('text');
    } catch (err) {
      value = '';
    }
    let res;
    try {
      res = runAction(isChat ? 'chat' : 'command', value);
    } catch (err) {
      res = { success: false, msg: `❌ ${err.message}` };
    }
    await interaction.editReply(replyPayload(res.msg));
    schedulePanelUpdate(false);
  }

  async function handleSlash(interaction) {
    if (interaction.commandName !== 'bot') return;
    if (!memberCanControl(interaction)) {
      return interaction.reply(replyWithFlags(PERMISSION_DENIED));
    }

    const sub = interaction.options.getSubcommand(false) || 'status';

    if (sub === 'panel') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await postOrUpdatePanel(true);
      return interaction.editReply(replyPayload('Control panel refreshed.'));
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let res;
    try {
      if (sub === 'chat') {
        res = control.chat(interaction.options.getString('text', true));
      } else if (sub === 'command') {
        res = control.command(interaction.options.getString('text', true));
      } else if (sub === 'player-mode') {
        const value = interaction.options.getBoolean('enabled');
        res = value === null || value === undefined
          ? control.togglePlayerMode()
          : control.setPlayerMode(value);
      } else {
        res = runAction(sub);
      }
    } catch (err) {
      res = { success: false, msg: `❌ ${err.message}` };
    }
    await interaction.editReply(replyPayload(res.msg));
    schedulePanelUpdate(false);
  }

  function replyWithFlags(content) {
    return { content: String(content || '').slice(0, 1900), flags: MessageFlags.Ephemeral };
  }

  async function handleInteraction(interaction) {
    if (interaction.isChatInputCommand()) return handleSlash(interaction);
    if (interaction.isButton()) return handleButton(interaction);
    if (interaction.isModalSubmit()) return handleModal(interaction);
  }

  // ---------- optional text commands (!connect, !status, ...) ----------

  async function handleTextCommand(message) {
    if (!settings.textCommands) return;
    if (!message || !message.author || message.author.bot) return;
    if (!settings.controlChannelId || message.channelId !== settings.controlChannelId) return;

    const text = String(message.content || '').trim();
    if (!text.startsWith('!')) return;

    const firstSpace = text.search(/\s/);
    const rawCmd = (firstSpace === -1 ? text.slice(1) : text.slice(1, firstSpace)).toLowerCase();
    const arg = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim();

    const aliases = {
      connect: 'connect',
      start: 'connect',
      disconnect: 'disconnect',
      stop: 'disconnect',
      reconnect: 'reconnect',
      restart: 'reconnect',
      status: 'status',
      help: 'help',
      say: 'chat',
      chat: 'chat',
      cmd: 'command',
      command: 'command',
      mc: 'command',
      playermode: 'player-mode',
      'player-mode': 'player-mode',
      panel: 'panel'
    };
    const action = aliases[rawCmd];
    if (!action) return;

    if (!memberCanControlMessage(message)) {
      await message.reply(replyPayload(PERMISSION_DENIED));
      return;
    }

    if (action === 'panel') {
      await postOrUpdatePanel(true);
      await message.reply(replyPayload('Control panel refreshed.'));
      return;
    }

    if ((action === 'chat' || action === 'command') && !arg) {
      await message.reply(replyPayload(`Usage: \`!${rawCmd} <${action === 'chat' ? 'message' : 'command'}>\``));
      return;
    }

    let res;
    try {
      res = runAction(action, arg);
    } catch (err) {
      res = { success: false, msg: `❌ ${err.message}` };
    }
    await message.reply(replyPayload(res.msg));
    schedulePanelUpdate(false);
  }

  // ---------- slash command registration ----------

  function buildSlashCommand() {
    return new SlashCommandBuilder()
      .setName('bot')
      .setDescription('Control the Aternos AFK bot')
      .addSubcommand((s) => s.setName('connect').setDescription('Connect the bot to the Minecraft server'))
      .addSubcommand((s) => s.setName('disconnect').setDescription('Disconnect the bot and stop auto-reconnect'))
      .addSubcommand((s) => s.setName('reconnect').setDescription('Reconnect the bot immediately'))
      .addSubcommand((s) => s.setName('status').setDescription('Show bot and server status'))
      .addSubcommand((s) =>
        s
          .setName('chat')
          .setDescription('Send a chat message in Minecraft')
          .addStringOption((o) =>
            o.setName('text').setDescription('Message to send').setRequired(true)
          )
      )
      .addSubcommand((s) =>
        s
          .setName('command')
          .setDescription('Run a Minecraft server command')
          .addStringOption((o) =>
            o.setName('text').setDescription('Command, e.g. /list').setRequired(true)
          )
      )
      .addSubcommand((s) =>
        s
          .setName('player-mode')
          .setDescription('Turn player-aware leave/rejoin mode on or off')
          .addBooleanOption((o) =>
            o
              .setName('enabled')
              .setDescription('true = leave when a player joins, false = stay online')
          )
      )
      .addSubcommand((s) => s.setName('panel').setDescription('Re-post or refresh the control panel'))
      .addSubcommand((s) => s.setName('help').setDescription('Show all bot controls'))
      .toJSON();
  }

  async function registerCommands(clientId) {
    try {
      const rest = new REST({ version: '10' }).setToken(settings.botToken);
      const route = settings.guildId
        ? Routes.applicationGuildCommands(clientId, settings.guildId)
        : Routes.applicationCommands(clientId);
      await rest.put(route, { body: [buildSlashCommand()] });
      log(
        'Discord',
        `Slash commands registered (${settings.guildId ? `guild ${settings.guildId}` : 'global'}).`
      );
    } catch (err) {
      log('Discord', `Slash command registration failed: ${err.message}`);
    }
  }

  // ---------- startup / shutdown ----------

  async function resolveChannels() {
    const fetchChannel = async (id, label) => {
      if (!id) return null;
      try {
        const channel = await client.channels.fetch(id);
        if (!channel || typeof channel.isTextBased !== 'function' || !channel.isTextBased()) {
          log('Discord', `${label} channel ${id} is not a text channel.`);
          return null;
        }
        return channel;
      } catch (err) {
        log('Discord', `Could not fetch ${label} channel ${id}: ${err.message}`);
        return null;
      }
    };

    logChannel = await fetchChannel(settings.logChannelId, 'log');
    controlChannel =
      settings.controlChannelId === settings.logChannelId
        ? logChannel
        : await fetchChannel(settings.controlChannelId, 'control');

    if (!logChannel) log('Discord', 'Log channel unavailable - webhook fallback will be used if configured.');
    if (!controlChannel) log('Discord', 'Control channel unavailable - control panel disabled.');
  }

  async function init() {
    if (!settings.enabled) {
      log('Discord', 'Discord integration is disabled in settings.json.');
      return;
    }
    if (!settings.botToken) {
      log('Discord', 'No bot token configured - control panel disabled (webhook logging still works).');
      return;
    }

    webhookDiscord.setChannelSink(sendToLogChannel);

    const intents = [GatewayIntentBits.Guilds];
    if (settings.textCommands) {
      intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
    }

    client = new Client({ intents, partials: [Partials.Channel] });

    let resolveReady;
    const readyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });
    const done = () => {
      if (resolveReady) {
        resolveReady();
        resolveReady = null;
      }
    };

    control.onChange(() => schedulePanelUpdate(false));

    client.once(Events.ClientReady, async (c) => {
      ready = true;
      log('Discord', `Logged in as ${c.user.tag}`);
      try {
        await resolveChannels();
        await registerCommands(c.user.id);
        if (controlChannel) {
          panelMessage = await findExistingPanel();
          await postOrUpdatePanel(true);
          log('Discord', 'Control panel is live. Use the panel buttons or /bot commands.');
        }
      } catch (err) {
        log('Discord', `Startup error: ${err.message}`);
      }
      done();
    });

    client.on(Events.InteractionCreate, (interaction) => {
      handleInteraction(interaction).catch((err) => log('Discord', `Interaction error: ${err.message}`));
    });

    if (settings.textCommands) {
      client.on(Events.MessageCreate, (message) => {
        handleTextCommand(message).catch((err) => log('Discord', `Text command error: ${err.message}`));
      });
    }

    client.on(Events.Error, (err) => log('Discord', `Client error: ${err.message}`));

    try {
      await client.login(settings.botToken);
    } catch (err) {
      ready = false;
      log('Discord', `Login failed: ${err.message}`);
      done();
      return;
    }

    // Wait for the ClientReady handler (channel resolution + panel + commands),
    // but never block bot startup for more than 10 seconds.
    let timer = null;
    await Promise.race([
      readyPromise,
      new Promise((resolve) => {
        timer = setTimeout(resolve, 10000);
      })
    ]);
    if (timer) clearTimeout(timer);
  }

  function stop() {
    stopped = true;
    ready = false;
    if (panelTimer) {
      clearTimeout(panelTimer);
      panelTimer = null;
    }
    webhookDiscord.setChannelSink(null);
    if (client) {
      try {
        client.destroy();
      } catch (err) {
        // ignore
      }
      client = null;
    }
  }

  return { init, stop, settings };
}

module.exports = { createDiscordBridge };
