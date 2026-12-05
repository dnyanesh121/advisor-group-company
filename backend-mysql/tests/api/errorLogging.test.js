'use strict';

/**
 * End to end through the real app and the real (pino) logger: an unexpected database error
 * whose message and SQL contain customer data must produce a generic 500 response and a log
 * line with only the error class, code and stack frames.
 */
const { Writable } = require('node:stream');
const request = require('supertest');
const { createApp } = require('../../src/app');
const { createLogger } = require('../../src/lib/logger');

const env = { TRUST_PROXY: 0, SESSION_COOKIE_NAME: 'fa_admin_sid', CORS_ADMIN_ORIGINS: [], CORS_PUBLIC_ORIGINS: [] };

const CUSTOMER = {
  name: 'Ravi Kumar Testname',
  mobile: '9876543210',
  email: 'ravi.customer@example.com',
  subject: 'Private subject text',
  message: 'Private message text',
};

function capture() {
  const lines = [];
  const raw = [];
  const destination = new Writable({
    write(chunk, enc, cb) {
      raw.push(chunk.toString());
      lines.push(JSON.parse(chunk.toString()));
      cb();
    },
  });
  return { lines, raw, destination };
}

/** Paths of every field named `field`, at any depth, in a parsed log line. */
function fieldPaths(value, field, path = '') {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const here = path ? `${path}.${key}` : key;
    return [...(key === field ? [here] : []), ...fieldPaths(child, field, here)];
  });
}

/** A pool whose every call fails the way mysql2 does: message set after creation, SQL attached. */
function failingPool() {
  const fail = () => {
    const err = new Error();
    err.message = `Duplicate entry '${CUSTOMER.email}' for key 'uk_x' (mobile ${CUSTOMER.mobile}, ${CUSTOMER.name})`;
    err.code = 'ER_DUP_ENTRY';
    err.errno = 1062;
    err.sql = `INSERT INTO enquiries (full_name, mobile) VALUES ('${CUSTOMER.name}', '${CUSTOMER.mobile}')`;
    err.sqlMessage = err.message;
    return Promise.reject(err);
  };
  return { query: jest.fn(fail), getConnection: jest.fn(fail), execute: jest.fn(fail) };
}

describe('unexpected errors are logged without customer data', () => {
  test('public enquiry hitting a database error: generic 500, safe log line', async () => {
    const { lines, raw, destination } = capture();
    const logger = createLogger({ level: 'info', destination });
    const sms = { enabled: false, dispatchSoon: jest.fn(), sweep: jest.fn(), drain: jest.fn() };
    const app = createApp({ env, logger, pool: failingPool(), sms });

    const res = await request(app).post('/api/contact').set('Content-Type', 'application/json').send(CUSTOMER);

    // HTTP behaviour unchanged: generic 500 with request id, nothing internal.
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, message: 'Internal server error', requestId: res.headers['x-request-id'] });

    const entry = lines.find((l) => l.msg === 'unhandled error');
    expect(entry).toBeDefined();
    expect(entry.level).toBe(50);
    expect(entry.reqId).toBe(res.headers['x-request-id']);
    expect(Object.keys(entry.err).sort()).toEqual(['code', 'errorClass', 'frames']);
    expect(entry.err.errorClass).toBe('Error');
    expect(entry.err.code).toBe('ER_DUP_ENTRY');
    expect(entry.err.frames.length).toBeGreaterThan(0);

    const everything = raw.join('');
    for (const value of [...Object.values(CUSTOMER), 'Duplicate entry', 'INSERT INTO']) {
      expect(everything).not.toContain(value);
    }
    // No raw stack, message or SQL field anywhere in any structured log line. (Checked as
    // field names, not text: logged frames are file paths, which may contain e.g. "stack".)
    for (const line of lines) {
      for (const field of ['stack', 'message', 'sql', 'sqlMessage']) {
        expect(fieldPaths(line, field)).toEqual([]);
      }
    }
  });
});
