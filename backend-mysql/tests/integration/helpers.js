'use strict';

const { randomUUID } = require('node:crypto');
const request = require('supertest');
const knexFactory = require('knex');
const { loadEnv } = require('../../src/config/env');
const { buildKnexConfig, createPool } = require('../../src/config/database');
const { createApp } = require('../../src/app');
const { createLogger } = require('../../src/lib/logger');
const { createUser: createUserService } = require('../../src/modules/admin-users/service');
const { resetTestDatabase } = require('./resetDb');

const env = loadEnv();
const { PW } = require('../fixtures');
const ADMIN = '/api/v1/admin';
const silent = createLogger({ level: 'silent' });

async function setupDb() {
  const knex = knexFactory(buildKnexConfig(env));
  await resetTestDatabase(knex, env.DB_NAME);
  const pool = createPool(env);
  return { knex, pool };
}

/** Each app instance has its own in-memory rate limiters; sessions live in MySQL. */
function makeApp(pool) {
  return createApp({ env, logger: silent, pool });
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

async function insertEnquiry(pool, { business = null, deleted = false, name = 'Test Person', mobile = '9876543210', subject = null, message = null } = {}) {
  let businessId = null;
  if (business) {
    const [[b]] = await pool.query('SELECT id FROM businesses WHERE slug = ?', [business]);
    businessId = b.id;
  }
  const publicId = randomUUID();
  await pool.query(
    `INSERT INTO enquiries (public_id, business_id, full_name, mobile, subject, message, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ${deleted ? 'NOW(3)' : 'NULL'})`,
    [publicId, businessId, name, mobile, subject, message],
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

module.exports = { env, PW, ADMIN, setupDb, makeApp, createUser, login, sessionFrom, insertEnquiry, auditRows, as, request };
