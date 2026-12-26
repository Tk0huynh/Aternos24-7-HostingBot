'use strict';

/**
 * Memory monitor: periodic heap usage logging.
 */
const { log } = require('./utils/logger');

const MEMORY_LOG_INTERVAL = 5 * 60 * 1000;   // 5 min

function startMemoryMonitor() {
  setInterval(() => {
    const mem = process.memoryUsage();
    const heapMB = (mem.heapUsed / 1024 / 1024).toFixed(2);
    const rssMB = (mem.rss / 1024 / 1024).toFixed(2);
    log('Memory', `Heap: ${heapMB} MB | RSS: ${rssMB} MB`);
  }, MEMORY_LOG_INTERVAL);
}

module.exports = { startMemoryMonitor };
