'use strict';

const { Writable } = require('node:stream');
const { createLogger } = require('../../src/lib/logger');

function capture() {
  const lines = [];
  const destination = new Writable({
    write(chunk, enc, cb) {
      lines.push(JSON.parse(chunk.toString()));
      cb();
    },
  });
  return { lines, destination };
}

describe('logger redaction', () => {
  test('redacts credentials, cookies and customer PII', () => {
    const { lines, destination } = capture();
    const logger = createLogger({ level: 'info', destination });
    logger.info({
      req: { headers: { authorization: 'Bearer abc', cookie: 'sid=1' } },
      user: { password: 'pw', email: 'a@b.c', mobile: '9876543210', name: 'Asha' },
      body: { anything: 'x' },
    });
    const out = JSON.stringify(lines[0]);
    for (const value of ['Bearer abc', 'sid=1', '"pw"', 'a@b.c', '9876543210', 'Asha', 'anything']) {
      expect(out).not.toContain(value);
    }
    expect(out).toContain('[REDACTED]');
  });

  test('redacts both the runtime and the migration database password', () => {
    const { lines, destination } = capture();
    const logger = createLogger({ level: 'info', destination });
    logger.info({ env: { DB_USER: 'fa_app', DB_PASSWORD: 'runtime-secret-AAA', DB_MIGRATION_PASSWORD: 'migration-secret-BBB' } }, 'probe');
    const out = JSON.stringify(lines[0]);
    expect(out).not.toContain('runtime-secret-AAA');
    expect(out).not.toContain('migration-secret-BBB');
    expect(lines[0].env).toMatchObject({ DB_PASSWORD: '[REDACTED]', DB_MIGRATION_PASSWORD: '[REDACTED]' });
  });

  test('defaults to info level', () => {
    expect(createLogger().level).toBe('info');
  });
});
