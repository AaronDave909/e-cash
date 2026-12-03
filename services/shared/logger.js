'use strict';

// The service passes its own pino so shared/ needs no node_modules of its own.
function createLogger(pino, service) {
  return pino({
    base: { service },
    level: process.env.LOG_LEVEL || 'info',
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
  });
}

module.exports = { createLogger };
