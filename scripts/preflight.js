'use strict';

const fs = require('node:fs');
const net = require('node:net');

function validateSettings(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('settings.json must contain a JSON object');
  }
  const server = settings.server;
  if (!server || typeof server.ip !== 'string' || !server.ip.trim() ||
      /yourserver|example\./i.test(server.ip)) {
    throw new Error('Set server.ip to your Minecraft server address');
  }
  if (!Number.isInteger(server.port) || server.port < 1 || server.port > 65535) {
    throw new Error('server.port must be an integer from 1 to 65535');
  }
  const account = settings['bot-account'];
  if (!account || typeof account.username !== 'string' || !account.username.trim()) {
    throw new Error('Set bot-account.username');
  }
  if (!['offline', 'microsoft'].includes(account.type)) {
    throw new Error('bot-account.type must be offline or microsoft');
  }
  if (settings.utils && settings.utils['auto-reconnect'] === false) {
    throw new Error('Enable utils.auto-reconnect for unattended operation');
  }
  return settings;
}

function probe(server) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: server.ip.trim(), port: server.port });
    socket.setTimeout(10000);
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('timeout', () => socket.destroy(new Error('timeout')));
    socket.once('error', () => reject(new Error('Minecraft TCP endpoint is unreachable; keep the existing bot and start the Minecraft server before deploying')));
  });
}

async function main() {
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync('settings.json', 'utf8'));
  } catch {
    throw new Error('Cannot read settings.json as JSON; check the mounted runtime configuration and file permissions');
  }
  validateSettings(settings);
  if (process.argv.includes('--connect')) await probe(settings.server);
  console.log('Preflight checks passed.');
}

if (require.main === module) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { validateSettings, probe };
