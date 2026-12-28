'use strict';

/**
 * Control API shared by the Discord panel/commands and console commands.
 * Every action returns { success, msg } and emits 'change' so the panel can
 * refresh itself.
 */
const { EventEmitter } = require('events');
const { botState } = require('./state');

function createControl({ config, botManager, playerGuard }) {
  const emitter = new EventEmitter();
  let lastStatusKey = '';

  function status() {
    const connected = botManager.isConnected();
    const yielded = !!botState.yielded;
    const stopped = !!botState.stopped;
    const playerMode = playerGuard
      ? playerGuard.isEnabled()
      : !!(config.utils && config.utils['player-aware'] && config.utils['player-aware'].enabled !== false);

    const serverCfg = config.server || {};
    const server = serverCfg.port ? `${serverCfg.ip}:${serverCfg.port}` : String(serverCfg.ip || '');

    let playersOnline = 0;
    let playersKnown = false;
    if (connected) {
      const list = typeof botManager.getRealPlayers === 'function' ? botManager.getRealPlayers() : [];
      playersOnline = list.length;
      playersKnown = true;
    } else if (yielded || botState.playersKnown) {
      playersOnline = Math.max(0, Number(botState.playersOnline) || 0);
      playersKnown = true;
    }

    let note = '';
    let pingError = '';
    if (yielded) {
      const reason = botState.yieldReason || 'Waiting for players to leave';
      pingError = botState.pingError || '';
      note = pingError
        ? `${reason} — server ping failed (${pingError}); will try to rejoin`
        : `${reason} — reconnecting automatically when the server is empty`;
    } else if (!connected && !stopped && (botState.reconnectAttempts || 0) > 0) {
      note = `Reconnecting (attempt ${botState.reconnectAttempts})`;
    }

    return {
      connected,
      yielded,
      stopped,
      playerMode,
      server,
      playersOnline,
      playersKnown,
      reconnectAttempts: botState.reconnectAttempts || 0,
      connectedAt: botState.connectedAt || 0,
      yieldedAt: botState.yieldedAt || 0,
      yieldReason: botState.yieldReason || '',
      pingError,
      note,
      canConnect: stopped || yielded,
      canDisconnect: !stopped,
      canReconnect: !stopped
    };
  }

  /** Emit 'change' only when something visible on the panel changed. */
  function emitChange() {
    const st = status();
    const key = JSON.stringify([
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
      st.server
    ]);
    if (key === lastStatusKey) return;
    lastStatusKey = key;
    emitter.emit('change', st);
  }

  for (const evt of ['spawn', 'status', 'playerJoined', 'playerLeft', 'end']) {
    botManager.on(evt, emitChange);
  }
  if (playerGuard) playerGuard.on('change', emitChange);

  function statusText(discordFormat = false) {
    const st = status();
    let stateText;
    if (st.connected) stateText = discordFormat ? '🟢 Online' : 'Online';
    else if (st.yielded) stateText = discordFormat ? '🟡 Waiting for players' : 'Waiting for players';
    else if (st.stopped) stateText = discordFormat ? '🔴 Stopped' : 'Stopped';
    else stateText = discordFormat ? '🟠 Connecting…' : 'Connecting...';

    const lines = [
      `**Status:** ${stateText}`,
      `**Server:** \`${st.server}\``,
      `**Players online:** ${st.playersKnown ? st.playersOnline : '—'}`,
      `**Player mode:** ${st.playerMode ? 'ON' : 'OFF'}`,
      `**Reconnects:** ${st.reconnectAttempts}`
    ];
    if (st.connected && st.connectedAt) {
      lines.push(`**Connected since:** <t:${Math.floor(st.connectedAt / 1000)}:R>`);
    }
    if (st.yielded && st.yieldedAt) {
      lines.push(`**Waiting since:** <t:${Math.floor(st.yieldedAt / 1000)}:R>`);
    }
    if (st.note) lines.push(`**Note:** ${st.note}`);

    if (discordFormat) return lines.join('\n');
    return lines.map((l) => l.replace(/\*\*/g, '').replace(/`/g, '')).join('\n');
  }

  // ---------- actions ----------

  function connect() {
    if (botManager.isConnected()) return { success: true, msg: 'Bot is already connected.' };

    const wasYielded = !!botState.yielded;
    let paused = false;
    if (wasYielded) {
      // Admin explicitly asked to join while players are online: pause player mode.
      if (playerGuard) playerGuard.pause();
      else {
        botState.yielded = false;
        botState.yieldedAt = 0;
        botState.yieldReason = '';
        botState.pingError = '';
      }
      paused = true;
    } else if (playerGuard) {
      playerGuard.cancelWaiting();
    }

    botState.stopped = false;
    botManager.connectNow();
    emitChange();
    return {
      success: true,
      msg: paused
        ? 'Joining now — Player mode paused while the bot stays online. Press "Player mode" to turn it back on.'
        : 'Connecting to the server...'
    };
  }

  function disconnect() {
    if (botState.stopped && !botManager.isConnected() && !botState.yielded) {
      return { success: true, msg: 'Bot is already stopped.' };
    }
    if (playerGuard) {
      playerGuard.cancelWaiting();
      playerGuard.cancelPendingLeave();
    } else {
      botState.yielded = false;
      botState.yieldedAt = 0;
      botState.yieldReason = '';
      botState.pingError = '';
    }
    botManager.disconnect();
    emitChange();
    return { success: true, msg: 'Bot disconnected. Auto-reconnect is paused until you press Connect.' };
  }

  function reconnect() {
    if (botState.stopped) return connect();

    const wasYielded = !!botState.yielded;
    let paused = false;
    if (wasYielded) {
      if (playerGuard) playerGuard.pause();
      else {
        botState.yielded = false;
        botState.yieldedAt = 0;
        botState.yieldReason = '';
        botState.pingError = '';
      }
      paused = true;
    } else if (playerGuard) {
      playerGuard.cancelWaiting();
    }

    botState.stopped = false;
    botManager.reconnectNow();
    emitChange();
    return {
      success: true,
      msg: paused
        ? 'Reconnecting now — Player mode paused while the bot stays online.'
        : 'Reconnecting...'
    };
  }

  function setPlayerMode(enabled) {
    if (!playerGuard) return { success: false, msg: 'Player-aware mode is not available.' };
    const want = !!enabled;
    if (want === playerGuard.isEnabled()) {
      return { success: true, msg: `Player mode is already ${want ? 'ON' : 'OFF'}.` };
    }
    const result = playerGuard.setEnabled(want);
    emitChange();
    if (want) {
      return {
        success: true,
        msg: 'Player mode ON — the bot leaves when a player joins and rejoins when the server is empty.'
      };
    }
    return {
      success: true,
      msg: result && result.resumed
        ? 'Player mode OFF — rejoining now; the bot will stay online with players.'
        : 'Player mode OFF — the bot will stay online even when players are in the server.'
    };
  }

  function togglePlayerMode() {
    return setPlayerMode(!(playerGuard && playerGuard.isEnabled()));
  }

  function chat(text) {
    const msg = String(text || '').trim();
    if (!msg) return { success: false, msg: 'Usage: provide a chat message.' };
    const err = botManager.sendChat(msg);
    return err ? { success: false, msg: `❌ ${err}` } : { success: true, msg: `💬 Sent chat: ${msg}` };
  }

  function command(text) {
    const raw = String(text || '').trim();
    if (!raw) return { success: false, msg: 'Usage: provide a command, e.g. /list.' };
    const cmd = raw.startsWith('/') ? raw : `/${raw}`;
    const err = botManager.sendChat(cmd);
    return err
      ? { success: false, msg: `❌ ${err}` }
      : { success: true, msg: `⌨️ Sent command: \`${cmd}\`` };
  }

  function helpText() {
    return [
      '**Aternos AFK Bot — Controls**',
      '**Panel buttons:** Connect / Join now, Disconnect, Reconnect, Chat, Command, Status, Player mode, Help',
      '**Slash commands:** `/bot connect`, `/bot disconnect`, `/bot reconnect`, `/bot status`, `/bot chat text:<msg>`, `/bot command text:</cmd>`, `/bot player-mode enabled:<true|false>`, `/bot panel`, `/bot help`',
      '**Player mode:** when ON, the bot leaves as soon as a player joins and rejoins when the server is empty.'
    ].join('\n');
  }

  return {
    status,
    statusText,
    connect,
    disconnect,
    reconnect,
    setPlayerMode,
    togglePlayerMode,
    chat,
    command,
    helpText,
    onChange(fn) {
      emitter.on('change', fn);
      return () => emitter.off('change', fn);
    }
  };
}

module.exports = { createControl };
