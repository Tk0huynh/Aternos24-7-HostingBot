'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isHealthy, summarize } = require('../scripts/healthcheck');
const { createTracker, track, stalled } = require('../scripts/supervisor');
const { validateSettings, probe } = require('../scripts/preflight');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

test('a live process is not ready until it stays spawned for 15 seconds', () => {
  const tracker = createTracker(1000);
  const message = { type: 'bot-health', connected: true, reconnectAttempts: 0 };
  let status = track(tracker, message, 2000);
  assert.equal(isHealthy(status, false, 2000), true);
  assert.equal(isHealthy(status, true, 16000), false);
  status = track(tracker, message, 17000);
  assert.equal(isHealthy(status, true, 17000), true);
});

test('a disconnect clears readiness even if a previous connection succeeded', () => {
  const tracker = createTracker(0);
  track(tracker, { type: 'bot-health', connected: true, reconnectAttempts: 0 }, 1000);
  const status = track(tracker, { type: 'bot-health', connected: false, reconnectAttempts: 1 }, 20000);
  assert.equal(isHealthy(status, false, 20000), true);
  assert.equal(isHealthy(status, true, 20000), false);
  assert.equal(isHealthy(status, false, 50001), false);
});

test('missing, malformed, future and stale status cannot pass health checks', () => {
  for (const status of [null, {}, { timestamp: '1000' }, { timestamp: 5000 }, { timestamp: -40000 }]) {
    assert.equal(isHealthy(status, false, 1000), false);
  }
  assert.equal(isHealthy({ timestamp: 1000, connected: true, readySince: null }, true, 1000), false);
});

test('workflow diagnostics show connection progress without dumping arbitrary status fields', () => {
  const report = summarize({ timestamp: 1000, connected: false, reconnectAttempts: 3,
    password: 'test-private-value', readySince: null }, 2000);
  assert.equal(report.phase, 'connecting');
  assert.equal(report.ready, false);
  assert.equal(report.reconnectAttempts, 3);
  assert.equal(report.heartbeatAgeSeconds, 1);
  assert.equal(JSON.stringify(report).includes('test-private-value'), false);
});

test('a stalled event loop is detected independently of reconnect state', () => {
  const tracker = createTracker(0);
  track(tracker, { type: 'bot-health', connected: true, reconnectAttempts: 0 }, 1000);
  assert.match(stalled(tracker, 91001), /event loop/);
});

test('a dead reconnect loop restarts, while continuing retries during an outage do not', () => {
  const tracker = createTracker(0);
  for (let now = 0; now <= 420000; now += 5000) {
    track(tracker, { type: 'bot-health', connected: false, reconnectAttempts: 1 }, now);
  }
  assert.match(stalled(tracker, 420001), /reconnect loop/);
  track(tracker, { type: 'bot-health', connected: false, reconnectAttempts: 2 }, 425000);
  assert.equal(stalled(tracker, 425000), null);
  assert.equal(track(tracker, { type: 'unexpected' }, 430000), null);
});

function waitingMessage(now) {
  return { type: 'bot-health', connected: false, reconnectAttempts: 0,
    yielded: true, stopped: false, playersKnown: true, playersOnline: 1,
    lastPingAt: now, pingHealthy: true };
}

test('player-aware mode can become ready when it leaves before the first heartbeat', () => {
  const tracker = createTracker(1000);
  let status = track(tracker, waitingMessage(1000), 1000);
  assert.equal(isHealthy(status, true, 1000), false);
  status = track(tracker, waitingMessage(16000), 16000);
  assert.equal(isHealthy(status, true, 16000), true);
  assert.equal(status.connected, false);
});

test('readiness rejects an unverified wait, a failed or stale ping, or a manual stop', () => {
  for (const invalid of [{ playersKnown: false }, { playersOnline: 0 },
    { lastPingAt: 0 }, { lastPingAt: 1000 }, { lastPingAt: 101000 },
    { pingHealthy: false }, { stopped: true }]) {
    const status = { ...waitingMessage(100000), timestamp: 100000,
      readySince: 80000, ...invalid };
    assert.equal(isHealthy(status, true, 100000), false, JSON.stringify(invalid));
  }
  const tracker = createTracker(1000);
  track(tracker, waitingMessage(1000), 1000);
  const status = track(tracker, { ...waitingMessage(16000), pingHealthy: false }, 16000);
  assert.equal(status.readySince, null);
});

test('active player checks and a manual pause do not trigger reconnect recovery', () => {
  for (const mode of ['yielded', 'stopped']) {
    const tracker = createTracker(1000);
    for (let now = 1000; now <= 501000; now += 5000) {
      const message = mode === 'yielded' ? waitingMessage(now) :
        { type: 'bot-health', connected: false, reconnectAttempts: 0, stopped: true };
      track(tracker, message, now);
      assert.equal(stalled(tracker, now), null, mode);
    }
    assert.match(stalled(tracker, 592000), /event loop/);
  }
});

test('a player guard that stops pinging is restarted even if heartbeats continue', () => {
  const tracker = createTracker(1000);
  for (let now = 1000; now <= 426000; now += 5000) {
    track(tracker, waitingMessage(1000), now);
  }
  assert.match(stalled(tracker, 426000), /Player-aware checks/);
});

test('resuming from a manual stop restores detection of a stuck reconnect loop', () => {
  const tracker = createTracker(1000);
  track(tracker, { type: 'bot-health', connected: false, reconnectAttempts: 0, stopped: true }, 1000);
  const resumed = { type: 'bot-health', connected: false, reconnectAttempts: 0, stopped: false };
  for (let now = 501000; now <= 926000; now += 5000) track(tracker, resumed, now);
  assert.match(stalled(tracker, 926000), /reconnect loop/);
});

function settings() {
  return { server: { ip: 'minecraft.test', port: 25565 },
    'bot-account': { username: 'AFK_Bot', type: 'offline' } };
}

test('preflight rejects unusable runtime settings without including secret values in errors', () => {
  assert.doesNotThrow(() => validateSettings(settings()));
  for (const value of [null, [], {}, { ...settings(), server: { ip: 'yourserver.aternos.me', port: 25565 } },
    { ...settings(), server: { ip: 'minecraft.test', port: '25565' } },
    { ...settings(), utils: { 'auto-reconnect': false } }]) {
    assert.throws(() => validateSettings(value));
  }
});

test('TCP preflight checks reachability without logging in a Minecraft player', async (t) => {
  const server = net.createServer((socket) => socket.end());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { if (server.listening) server.close(); });
  const port = server.address().port;
  await probe({ ip: '127.0.0.1', port });
  await new Promise((resolve) => server.close(resolve));
  await assert.rejects(probe({ ip: '127.0.0.1', port }), /unreachable/);
});

test('supervisor reports child health and forwards shutdown without leaving a child running', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-supervisor-test-'));
  const entrypoint = path.join(directory, 'child.js');
  const statusPath = path.join(directory, 'status.json');
  const pidPath = path.join(directory, 'child.pid');
  fs.writeFileSync(entrypoint, `
    require('node:fs').writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
    const report = () => process.send({type: 'bot-health', connected: true, reconnectAttempts: 0});
    report();
    setInterval(report, 50);
    process.on('SIGTERM', () => process.exit(0));
  `);
  const supervisor = spawn(process.execPath, ['-e', `
    require(process.argv[1]).main({entrypoint: process.argv[2], preload: false});
    process.stdin.once('data', () => process.emit('SIGTERM'));
  `, path.resolve('scripts/supervisor.js'), entrypoint], {
    env: { ...process.env, BOT_STATUS_PATH: statusPath }, stdio: ['pipe', 'ignore', 'pipe']
  });
  const exited = once(supervisor, 'exit');
  t.after(() => {
    if (supervisor.exitCode === null) supervisor.kill('SIGKILL');
    if (fs.existsSync(pidPath)) {
      try { process.kill(Number(fs.readFileSync(pidPath)), 'SIGKILL'); } catch { /* already stopped */ }
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(statusPath) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(fs.existsSync(statusPath), true);
  assert.equal(JSON.parse(fs.readFileSync(statusPath)).connected, true);
  supervisor.stdin.end('stop');
  const [code] = await exited;
  assert.equal(code, 0);
  assert.equal(fs.existsSync(statusPath), false);
  assert.throws(() => process.kill(Number(fs.readFileSync(pidPath)), 0), { code: 'ESRCH' });
});
