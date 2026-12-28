'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness({ autoReconnect = true, emitsEnd = true, throwsOnEnd = false } = {}) {
  const state = { connected: false, stopped: false, yielded: false, reconnectAttempts: 0 };
  const timers = new Map();
  let timerId = 0;
  const schedule = (callback, delay) => {
    const id = ++timerId;
    timers.set(id, { callback, delay });
    return id;
  };
  const imports = {
    events: { EventEmitter },
    mineflayer: {},
    'mineflayer-pathfinder': {},
    './modules': {},
    '../utils/logger': { log() {} },
    '../state': { botState: state }
  };
  const module = { exports: {} };
  const filename = path.resolve('src/bot/botManager.js');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected dependency: ${name}`);
      return imports[name];
    },
    setTimeout: schedule,
    clearTimeout(id) { timers.delete(id); },
    clearInterval() {}
  }, { filename });
  const { BotManager } = module.exports;
  const manager = new BotManager({ server: {}, utils: { 'auto-reconnect': autoReconnect } }, () => {});
  const bot = new EventEmitter();
  bot.endCalls = 0;
  bot.end = (reason) => {
    bot.endCalls++;
    if (throwsOnEnd) throw new Error('already closed');
    if (emitsEnd) bot.emit('end', reason);
  };
  manager.bot = bot;
  manager.wireEvents();
  manager.connectionTimeoutId = schedule(() => { throw new Error('150s timeout should be cleared'); }, 150000);
  return { manager, bot, state, timers };
}

test('ECONNRESET before spawn retries without waiting 150 seconds or requiring end', () => {
  const { manager, bot, state, timers } = harness({ emitsEnd: false });
  bot.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
  assert.equal(state.reconnectAttempts, 1);
  assert.equal(bot.endCalls, 1);
  assert.equal(manager.connectionTimeoutId, null);
  assert.equal(timers.size, 1);
  assert.ok([...timers.values()][0].delay < 150000);
  let attempts = 0;
  manager.createBot = () => { attempts++; };
  [...timers.values()][0].callback();
  assert.equal(attempts, 1);
});

test('error followed by end or another error preserves exactly one reconnect timer', () => {
  const { manager, bot, state, timers } = harness();
  bot.emit('error', new Error('read ECONNRESET'));
  const id = manager.reconnectTimeoutId;
  bot.emit('end', 'socketClosed');
  bot.emit('error', new Error('socket already closed'));
  assert.equal(state.reconnectAttempts, 1);
  assert.equal(bot.endCalls, 1);
  assert.equal(timers.size, 1);
  assert.equal(manager.reconnectTimeoutId, id);
  assert.ok(timers.has(id));
});

test('a connected bot keeps end as the source of reconnect scheduling', () => {
  const { bot, state, timers } = harness();
  state.connected = true;
  bot.emit('error', new Error('read ECONNRESET'));
  assert.equal(bot.endCalls, 0);
  assert.equal(state.reconnectAttempts, 0);
  bot.emit('end', 'socketClosed');
  assert.equal(state.reconnectAttempts, 1);
  assert.equal(timers.size, 1);
});

test('errors from an old bot, a manual stop or player-aware waiting do not create retries', () => {
  for (const mode of ['old-bot', 'stopped', 'yielded']) {
    const { manager, bot, state } = harness();
    if (mode === 'old-bot') manager.bot = new EventEmitter();
    else state[mode] = true;
    bot.emit('error', new Error('read ECONNRESET'));
    assert.equal(bot.endCalls, 0, mode);
    assert.equal(state.reconnectAttempts, 0, mode);
  }
});

test('disabled auto-reconnect closes the failed attempt and stays stopped', () => {
  const { bot, state, timers } = harness({ autoReconnect: false });
  bot.emit('error', new Error('read ECONNRESET'));
  assert.equal(bot.endCalls, 1);
  assert.equal(state.stopped, true);
  assert.equal(state.reconnectAttempts, 0);
  assert.equal(timers.size, 0);
});

test('an exception while closing the failed socket does not lose the retry', () => {
  const { bot, state, timers } = harness({ throwsOnEnd: true });
  assert.doesNotThrow(() => bot.emit('error', new Error('read ECONNRESET')));
  assert.equal(state.reconnectAttempts, 1);
  assert.equal(timers.size, 1);
});
