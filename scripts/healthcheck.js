'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const STATUS_PATH = process.env.BOT_STATUS_PATH || path.join(os.tmpdir(), 'aternos-bot-health.json');

function isHealthy(status, ready = false, now = Date.now()) {
  if (!status || !Number.isFinite(status.timestamp)) return false;
  const age = now - status.timestamp;
  if (age < 0 || age > 30000) return false;
  if (!ready) return true;
  return status.connected === true && Number.isFinite(status.readySince) &&
    status.readySince <= now && now - status.readySince >= 15000;
}

if (require.main === module) {
  try {
    const status = JSON.parse(fs.readFileSync(STATUS_PATH, 'utf8'));
    process.exitCode = isHealthy(status, process.argv.includes('--ready')) ? 0 : 1;
  } catch {
    process.exitCode = 1;
  }
}

module.exports = { isHealthy, STATUS_PATH };
