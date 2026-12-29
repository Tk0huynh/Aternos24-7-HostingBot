'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const vm = require('node:vm');

// All Discord requests are replaced with an in-memory transport.
function loadPanel(dataDirectory, request, { fsImpl = fs, webhook = 'https://example.invalid/panel' } = {}) {
  const filename = path.resolve('src/discord/webhookPanel.js');
  const logs = [];
  const imports = {
    fs: fsImpl,
    path,
    crypto,
    '../utils/logger': { log: (...args) => logs.push(args.join(' ')) },
    './panel': {
      buildPanelPayload() {
        const embed = { setFooter() {}, addFields() {}, toJSON: () => ({ description: 'Test status' }) };
        return { embeds: [embed] };
      }
    },
    '../notifications/discord': {
      webhookUrl: () => webhook,
      isPanelConfigured: () => true,
      requestWebhook: (_discord, options) => request(options)
    }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    __dirname: path.dirname(filename),
    process: { env: { BOT_DATA_DIR: dataDirectory }, pid: process.pid },
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected dependency: ${name}`);
      return imports[name];
    },
    setTimeout,
    clearTimeout
  }, { filename });
  const control = { status: () => ({ connected: true }), onChange() {} };
  return { ...module.exports, logs,
    create: () => module.exports.createWebhookPanel({ config: { discord: {} }, control }) };
}

function dataDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'webhook-panel-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, 'data');
}

test('a replacement process edits the saved panel instead of posting another message', async (t) => {
  const directory = dataDirectory(t);
  const calls = [];
  const transport = async (options) => {
    calls.push(options);
    return { statusCode: 200, body: { id: '123456789' } };
  };
  const first = loadPanel(directory, transport);
  const panel = first.create();
  await panel.init();
  panel.stop();
  const state = JSON.parse(fs.readFileSync(first.DEFAULT_STATE_PATH, 'utf8'));
  assert.equal(state.messageId, '123456789');
  assert.equal(fs.readFileSync(first.DEFAULT_STATE_PATH, 'utf8').includes('https://'), false);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(first.DEFAULT_STATE_PATH).mode & 0o777, 0o600);
  }
  const replacement = loadPanel(directory, transport).create();
  await replacement.init();
  replacement.stop();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[1].method, 'PATCH');
  assert.equal(calls[1].messageId, '123456789');
});

test('a deleted Discord message is replaced and the replacement ID is persisted', async (t) => {
  const directory = dataDirectory(t);
  const first = loadPanel(directory, async () => ({ statusCode: 200, body: { id: 'old-id' } }));
  const old = first.create();
  await old.init();
  old.stop();
  const calls = [];
  const next = loadPanel(directory, async (options) => {
    calls.push(options.method);
    return options.method === 'PATCH' ? { statusCode: 404, body: { code: 10008 } } :
      { statusCode: 200, body: { id: 'replacement-id' } };
  });
  const panel = next.create();
  await panel.init();
  panel.stop();
  assert.deepEqual(calls, ['PATCH', 'POST']);
  assert.equal(JSON.parse(fs.readFileSync(next.DEFAULT_STATE_PATH)).messageId, 'replacement-id');
});

test('changing the webhook creates a panel for the new destination', async (t) => {
  const directory = dataDirectory(t);
  const first = loadPanel(directory, async () => ({ statusCode: 200, body: { id: 'old-id' } }));
  const old = first.create();
  await old.init();
  old.stop();
  const calls = [];
  const next = loadPanel(directory, async (options) => {
    calls.push(options.method);
    return { statusCode: 200, body: { id: 'new-id' } };
  }, { webhook: 'https://example.invalid/another-panel' });
  const panel = next.create();
  await panel.init();
  panel.stop();
  assert.deepEqual(calls, ['POST']);
  assert.equal(JSON.parse(fs.readFileSync(next.DEFAULT_STATE_PATH)).messageId, 'new-id');
});

test('a failed atomic save retains the old state and removes the temporary file', async (t) => {
  const directory = dataDirectory(t);
  const first = loadPanel(directory, async () => ({ statusCode: 200, body: { id: 'old-id' } }));
  const old = first.create();
  await old.init();
  old.stop();
  const original = fs.readFileSync(first.DEFAULT_STATE_PATH, 'utf8');
  const next = loadPanel(directory, async (options) => options.method === 'PATCH' ?
    { statusCode: 404, body: { code: 10008 } } : { statusCode: 200, body: { id: 'new-id' } }, {
    fsImpl: { ...fs, renameSync() { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); } }
  });
  const panel = next.create();
  await panel.init();
  panel.stop();
  assert.equal(fs.readFileSync(first.DEFAULT_STATE_PATH, 'utf8'), original);
  assert.deepEqual(fs.readdirSync(directory), ['.webhook-panel.json']);
  assert.ok(next.logs.some((line) => line.includes('Could not save webhook panel state')));
});
