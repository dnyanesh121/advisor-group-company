'use strict';

const pino = require('pino');

/**
 * Structured logger. Credentials, cookies and customer PII are always redacted.
 * Request bodies are never logged.
 */
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  'body',
  'req.body',
  '*.password',
  '*.password_hash',
  '*.passwordHash',
  '*.DB_PASSWORD',
  '*.DB_MIGRATION_PASSWORD',
  '*.apiKey',
  '*.mobile',
  '*.email',
  '*.name',
  '*.full_name',
  '*.fullName',
  '*.subject',
  '*.message',
];

function createLogger({ level = 'info', destination } = {}) {
  return pino({ level, redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, destination);
}

module.exports = { createLogger, REDACT_PATHS };
