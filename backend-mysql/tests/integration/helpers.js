'use strict';

const { randomUUID } = require('node:crypto');
const request = require('supertest');
const knexFactory = require('knex');
const { loadEnv } = require('../../src/config/env');
const { buildKnexConfig, createPool } = require('../../src/config/database');
const { createApp } = require('../../src/app');
const { createLogger } = require('../../src/lib/logger');
const { createUser: createUserService } = require('../../src/modules/admin-users/service');
const { createSmsService } = require('../../src/modules/sms/service');
const { createFast2SmsClient } = require('../../src/modules/sms/fast2sms');
const { resetTestDatabase } = require('./resetDb');

const env = loadEnv();
const { PW, FAKE_SMS_KEY } = require('../fixtures');
const ADMIN = '/api/v1/admin';
const silent = createLogger({ level: 'silent' });

async function setupDb() {
  const knex = knexFactory(buildKnexConfig(env));
  await resetTestDatabase(knex, env.DB_NAME);
  const pool = createPool(env);
  return { knex, pool };
}

/**
 * Fake Fast2SMS transport: records every request and answers from `responses`
 * (a function or a fixed reply). Nothing ever leaves the process.
 */
function fakeTransport(reply = () => ({ return: true, request_id: 'fake-req-1' })) {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = typeof reply === 'function' ? await reply(calls.length) : reply;
    if (r instanceof Error) throw r;
    return { status: 200, json: async () => r };
  };
  transport.calls = calls;
  return transport;
}

/** SMS service for tests. Without a transport it is disabled (no client): nothing can be sent. */
function makeSms(pool, { transport, logger = silent, ...opts } = {}) {
  const client = transport ? createFast2SmsClient({ apiKey: FAKE_SMS_KEY, transport }) : null;
  return createSmsService({ pool, logger, client, ...opts });
}

/** Each app instance has its own in-memory rate limiters; sessions live in MySQL. */
function makeApp(pool, { sms = makeSms(pool), appEnv = env, logger = silent } = {}) {
  return createApp({ env: appEnv, logger, pool, sms });
}

async function createUser(pool, { email, name, role, businesses = [], password = PW, mustChangePassword = false }) {
  return createUserService(pool, {
    ctx: { adminId: null, ip: null, requestId: null },
    email,
    name,
    role,
    password,
    businesses,
    mustChangePassword,
  });
}

function sessionFrom(res) {
  const raw = [].concat(res.headers['set-cookie'] || []).find((c) => c.startsWith(`${env.SESSION_COOKIE_NAME}=`));
  const token = raw.split(';')[0].split('=').slice(1).join('=');
  return { token, cookie: `${env.SESSION_COOKIE_NAME}=${token}`, csrf: res.body.data.csrfToken, raw, body: res.body };
}

/** Logs in through a fresh app so tests are not limited by the login rate limiter. */
async function login(pool, email, password = PW) {
  const res = await request(makeApp(pool)).post(`${ADMIN}/auth/login`).send({ email, password });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return sessionFrom(res);
}

// email and message are NOT NULL (migration 20261207000001), as the public API requires both.
async function insertEnquiry(pool, {
  business = null, deleted = false, name = 'Test Person', mobile = '9876543210',
  email = 'visitor@example.com', subject = null, message = 'Please call me back.',
} = {}) {
  let businessId = null;
  if (business) {
    const [[b]] = await pool.query('SELECT id FROM businesses WHERE slug = ?', [business]);
    businessId = b.id;
  }
  const publicId = randomUUID();
  await pool.query(
    `INSERT INTO enquiries (public_id, business_id, full_name, mobile, email, subject, message, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ${deleted ? 'NOW(3)' : 'NULL'})`,
    [publicId, businessId, name, mobile, email, subject, message],
  );
  return publicId;
}

async function auditRows(pool, action, entityId) {
  const [rows] = await pool.query(
    'SELECT action, entity_id, changes, admin_id FROM audit_logs WHERE action = ? AND (? IS NULL OR entity_id = ?) ORDER BY id',
    [action, entityId || null, entityId || null],
  );
  return rows;
}

/** Authenticated request helper: adds cookie and (for non-GET) the CSRF token. */
function as(app, s) {
  const wrap = (method) => (path) => {
    const r = request(app)[method](`${ADMIN}${path}`).set('Cookie', s.cookie);
    return method === 'get' ? r : r.set('X-CSRF-Token', s.csrf);
  };
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), put: wrap('put'), delete: wrap('delete') };
}

/** GET /enquiries/export as `s`, with the raw response bytes in res.body (a Buffer). */
function downloadExport(app, s, query = '') {
  return as(app, s).get(`/enquiries/export${query}`).buffer(true).parse((res, cb) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
}

/** Minimal RFC 4180 parser for verification (handles quoted newlines and doubled quotes). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), (i += 1);
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') row.push(cell), (cell = '');
    else if (c === '\r' && text[i + 1] === '\n') row.push(cell), rows.push(row), (row = []), (cell = ''), (i += 1);
    else cell += c;
  }
  return rows;
}

/**
 * Deterministic stale-read-after-lock check, no sleeps. A separate transaction locks a row
 * (`lockSql`, a single-table FOR UPDATE) and makes `writes`. `send(pool)` must build its app
 * on the given instrumented pool and return the request. The writes are committed only once
 * the request's transaction has started and the server shows its locking read executing, i.e.
 * waiting for the held lock (information_schema.PROCESSLIST, same on MySQL 8 and TiDB). So
 * every run exercises the race: on TiDB the request's plain reads see the snapshot taken before
 * the commit, its locking reads the committed values. If the request finishes without reaching
 * a locking read, or its locking read completes while the lock is held, this throws.
 * `lockReadPattern` selects which of the request's locking reads is the contended one (default:
 * the first); earlier locking reads on other rows are let through.
 */
async function commitWhileRequestWaits(pool, { lockSql, lockParams = [], writes = [], timeoutMs = 10000, lockReadPattern = /./ }, send) {
  let lockReadSent;
  const reachedLockRead = new Promise((resolve) => (lockReadSent = resolve));
  const instrumented = Object.create(pool);
  instrumented.getConnection = async function instrumentedGetConnection() {
    const conn = await pool.getConnection();
    const begin = conn.beginTransaction.bind(conn);
    const query = conn.query.bind(conn);
    let inTransaction = false;
    conn.beginTransaction = async (...args) => {
      const result = await begin(...args);
      inTransaction = true;
      return result;
    };
    conn.query = (sql, params) => {
      const pending = query(sql, params);
      const text = String(sql && sql.sql ? sql.sql : sql);
      // Wrapped in an object: resolving with the promise itself would wait for the query.
      if (inTransaction && /\bFOR UPDATE\s*$/.test(text) && lockReadPattern.test(text)) {
        lockReadSent({ pending, threadId: conn.connection.threadId, text });
      }
      return pending;
    };
    return conn;
  };

  const lockConn = await pool.getConnection();
  try {
    await lockConn.beginTransaction();
    await lockConn.query(lockSql, lockParams);
    for (const [sql, params = []] of writes) await lockConn.query(sql, params);
    const response = Promise.resolve(send(instrumented)).then((r) => r); // supertest starts on then()
    const lockRead = await Promise.race([
      reachedLockRead,
      response.then(() => {
        throw new Error('the request finished without reaching a locking read inside its transaction');
      }),
    ]);
    let lockReadDone = false;
    lockRead.pending.then(() => (lockReadDone = true), () => (lockReadDone = true));
    // Wait (bounded) until the server is executing that statement on the request's connection.
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (lockReadDone) throw new Error('the locking read completed while the row lock was held: the test lock is not contended');
      const [rows] = await pool.query('SELECT INFO FROM information_schema.PROCESSLIST WHERE ID = ?', [lockRead.threadId]);
      if (rows.length && /FOR UPDATE/i.test(String(rows[0].INFO || ''))) break;
      if (Date.now() > deadline) throw new Error(`the locking read was not seen waiting on the server within ${timeoutMs} ms`);
      await new Promise((r) => setTimeout(r, 5));
    }
    await lockConn.commit();
    return await response;
  } catch (err) {
    await lockConn.rollback().catch(() => {});
    throw err;
  } finally {
    lockConn.release();
  }
}

module.exports = {
  env, PW, ADMIN, silent, setupDb, makeApp, makeSms, fakeTransport, createUser, login, sessionFrom, insertEnquiry, auditRows, as, request,
  downloadExport, parseCsv, commitWhileRequestWaits,
};
