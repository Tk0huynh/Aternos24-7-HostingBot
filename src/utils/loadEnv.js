'use strict';

/**
 * Load KEY=VALUE pairs from a .env file into process.env without overriding
 * variables that are already set in the environment (host env wins over .env).
 * Uses Node's built-in process.loadEnvFile when available, with a small
 * parser fallback for older Node versions.
 */
const fs = require('fs');

function loadEnvFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;

  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(filePath);
    return true;
  }

  const text = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;

    const key = line.slice(0, eq).trim();
    if (!key || process.env[key] !== undefined) continue;

    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
  return true;
}

module.exports = { loadEnvFile };
