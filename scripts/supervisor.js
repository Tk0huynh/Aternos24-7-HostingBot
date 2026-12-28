'use strict';

const { fork } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { STATUS_PATH, isWaitingForPlayers } = require('./healthcheck');

function createTracker(now = Date.now()) {
  return { lastHeartbeat: now, lastProgress: now, signature: null, readySince: null,
    stopped: false, yielded: false };
}

function track(tracker, message, now = Date.now()) {
  if (message.type !== 'bot-health' || typeof message.connected !== 'boolean' ||
      !Number.isInteger(message.reconnectAttempts)) return null;
  tracker.lastHeartbeat = now;
  tracker.stopped = message.stopped === true;
  tracker.yielded = message.yielded === true;
  const status = {
    timestamp: now,
    connected: message.connected,
    reconnectAttempts: message.reconnectAttempts,
    stopped: tracker.stopped,
    yielded: tracker.yielded,
    playersKnown: message.playersKnown === true,
    playersOnline: Number.isInteger(message.playersOnline) ? message.playersOnline : 0,
    lastPingAt: Number.isFinite(message.lastPingAt) ? message.lastPingAt : 0,
    pingHealthy: message.pingHealthy === true
  };
  // Successful and failed server pings both show the player guard is working.
  const signature = `${message.connected}:${message.reconnectAttempts}:${status.stopped}:${status.yielded}:${status.lastPingAt}`;
  if (signature !== tracker.signature) {
    tracker.lastProgress = now;
    tracker.signature = signature;
  }
  const available = !status.stopped && (status.connected || isWaitingForPlayers(status, now));
  tracker.readySince = available ? (tracker.readySince ?? now) : null;
  return { ...status, readySince: tracker.readySince };
}

function stalled(tracker, now = Date.now()) {
  // Allow the application's 150s connection timeout and 120s retry backoff.
  if (now - tracker.lastHeartbeat > 90000) return 'Bot event loop stopped responding';
  if (!tracker.stopped && tracker.readySince === null && now - tracker.lastProgress > 420000) {
    return tracker.yielded ? 'Player-aware checks stopped making progress' :
      'Bot reconnect loop stopped making progress';
  }
  return null;
}

function main(options = {}) {
  fs.rmSync(STATUS_PATH, { force: true });
  const tracker = createTracker();
  const child = fork(options.entrypoint || path.join(__dirname, '..', 'index.js'), [], {
    execArgv: options.preload === false ? [] : ['--require', path.join(__dirname, '..', 'src', 'runtimeHealth.js')],
    stdio: ['inherit', 'inherit', 'inherit', 'ipc']
  });
  let stopping = false;
  let exitCode = 1;

  function stop(code, reason) {
    if (stopping) return;
    stopping = true;
    exitCode = code;
    console.log(`[Supervisor] ${reason}`);
    fs.rmSync(STATUS_PATH, { force: true });
    child.kill('SIGTERM');
    setTimeout(() => {
      child.kill('SIGKILL');
      process.exit(exitCode);
    }, 10000).unref();
  }

  child.on('message', (message) => {
    if (stopping || !message || typeof message !== 'object') return;
    const status = track(tracker, message);
    if (!status) return;
    try {
      fs.writeFileSync(`${STATUS_PATH}.tmp`, JSON.stringify(status), { mode: 0o600 });
      fs.renameSync(`${STATUS_PATH}.tmp`, STATUS_PATH);
    } catch (error) {
      stop(1, `Cannot write health status: ${error.code}`);
    }
  });
  child.on('error', () => stop(1, 'Cannot start bot process'));
  child.on('exit', () => {
    fs.rmSync(STATUS_PATH, { force: true });
    process.exit(stopping ? exitCode : 1);
  });
  setInterval(() => {
    const reason = stalled(tracker);
    if (reason) stop(1, reason);
  }, 5000).unref();
  process.on('SIGTERM', () => stop(0, 'Stopping for container shutdown'));
  process.on('SIGINT', () => stop(0, 'Stopping by request'));
}

if (require.main === module) main();
module.exports = { createTracker, track, stalled, main };
