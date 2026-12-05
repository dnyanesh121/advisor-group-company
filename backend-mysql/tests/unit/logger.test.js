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

  test('defaults to info level', () => {
    expect(createLogger().level).toBe('info');
  });
});
