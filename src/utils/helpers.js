'use strict';

/**
 * Shared helpers.
 */

// Format a timestamp as HH:MM:SS
function formatTime(ts) {
  const d = new Date(ts);
  return d.toTimeString().slice(0, 8);
}

// Clamp a number between min and max
function clamp(num, min, max) {
  return Math.min(Math.max(num, min), max);
}

// Safe random integer in [min, max]
function randomInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

module.exports = { formatTime, clamp, randomInt };
