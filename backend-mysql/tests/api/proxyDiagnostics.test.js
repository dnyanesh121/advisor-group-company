'use strict';

// TEMPORARY P2-02 diagnostic. Remove this file together with src/middlewares/proxyDiagnostics.js.
const { Writable } = require('node:stream');
const express = require('express');
const request = require('supertest');
const { createApp } = require('../../src/app');
const { createLogger } = require('../../src/lib/logger');
const { loadEnv } = require('../../src/config/env');
const { proxyDiagnostics, mountProxyDiagnostics, classify, LOGIN_PATH, MAX_XFF_CLASSES } = require('../../src/middlewares/proxyDiagnostics');

// Example addresses. VISITOR stands for a real client, EDGE for a platform-internal hop,
// FORGED_* are what a client might put in X-Forwarded-For itself.
const VISITOR = '8.8.4.4';
const EDGE = '10.28.149.16';
const EDGE2 = '10.30.53.221';
const FORGED_1 = '203.0.113.77';
const FORGED_2 = '198.51.100.9';
const ALL_ADDRESSES = [VISITOR, EDGE, EDGE2, FORGED_1, FORGED_2, '127.0.0.1', '::ffff:127.0.0.1'];

function capture() {
  const raw = [];
  const destination = new Writable({
    write(chunk, _enc, cb) {
      raw.push(chunk.toString());
      cb();
    },
  });
  const logger = createLogger({ level: 'info', destination });
  const lines = () => raw.map((l) => JSON.parse(l));
  const diag = () => lines().filter((l) => l.msg === 'proxy diagnostics').map((l) => l.proxyDiag);
  return { logger, raw, lines, diag };
}

/** A pool where every query succeeds with no rows: login of any email → unknown account → 401. */
const emptyPool = {
  // The per-source lockout check counts login_attempts (0 here); every other query returns no rows.
  query: jest.fn(async (sql) => (/FROM login_attempts/.test(sql) ? [[{ n: 0 }]] : [[]])),
  getConnection: jest.fn(),
};
const baseEnv = { TRUST_PROXY: 0, SESSION_COOKIE_NAME: 'fa_admin_sid', CORS_ADMIN_ORIGINS: [], CORS_PUBLIC_ORIGINS: [] };
const sms = { enabled: false, skipReason: 'sms_disabled', dispatchSoon: jest.fn() };
const BODY = { email: 'tp-test@example.invalid', password: 'not-a-real-password' };

function appWith(opts) {
  const { trustProxy, logger } = opts;
  const enabled = 'enabled' in opts ? opts.enabled : true; // an explicit undefined stays undefined
  return createApp({ env: { ...baseEnv, TRUST_PROXY: trustProxy, PROXY_DIAGNOSTICS: enabled }, logger, pool: emptyPool, sms });
}

function login(app, xff, extraHeaders = {}) {
  let r = request(app).post(LOGIN_PATH).set(extraHeaders);
  if (xff !== undefined) r = r.set('X-Forwarded-For', xff);
  return r.send(BODY);
}

function expectNoRawAddresses(raw) {
  const text = raw.join('');
  for (const ip of ALL_ADDRESSES) expect(text).not.toContain(ip);
}

describe('classify()', () => {
  test.each([
    ['8.8.4.4', 'public'],
    ['2a00:1450:4001::1', 'public'],
    ['10.28.149.16', 'private'],
    ['172.16.0.1', 'private'],
    ['192.168.1.1', 'private'],
    ['fd00::1', 'private'],
    ['127.0.0.1', 'loopback'],
    ['::1', 'loopback'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['::ffff:10.1.2.3', 'private'],
    ['169.254.1.1', 'linklocal'],
    ['fe80::1', 'linklocal'],
    ['100.64.0.1', 'cgnat'],
    ['203.0.113.77', 'doc'],
    ['198.51.100.9', 'doc'],
    ['192.0.2.1', 'doc'],
    ['2001:db8::1', 'doc'],
    ['8.8.4.4:443', 'public'],
    ['[2a00:1450:4001::1]', 'public'],
    ['unknown', 'invalid'],
    ['<script>', 'invalid'],
    ['999.1.1.1', 'invalid'],
    ['', 'empty'],
    [undefined, 'empty'],
  ])('%j → %s', (value, expected) => {
    expect(classify(value)).toBe(expected);
  });
});

describe('disabled by default', () => {
  test('PROXY_DIAGNOSTICS defaults to false and only "true" enables it', () => {
    const base = { DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'n' };
    expect(loadEnv(base).PROXY_DIAGNOSTICS).toBe(false);
    expect(loadEnv({ ...base, PROXY_DIAGNOSTICS: 'false' }).PROXY_DIAGNOSTICS).toBe(false);
    expect(loadEnv({ ...base, PROXY_DIAGNOSTICS: '' }).PROXY_DIAGNOSTICS).toBe(false);
    expect(loadEnv({ ...base, PROXY_DIAGNOSTICS: 'true' }).PROXY_DIAGNOSTICS).toBe(true);
    expect(() => loadEnv({ ...base, PROXY_DIAGNOSTICS: 'yes' })).toThrow('PROXY_DIAGNOSTICS');
  });

  test.each([[false], [undefined]])('PROXY_DIAGNOSTICS=%s: nothing mounted, no diagnostic lines', async (flag) => {
    const c = capture();
    const app = appWith({ trustProxy: 1, enabled: flag, logger: c.logger });
    const res = await login(app, `${FORGED_1}, ${VISITOR}, ${EDGE}`);
    expect(res.status).toBe(401);
    expect(c.diag()).toEqual([]);
    expect(c.raw.join('')).not.toContain('proxy diagnostics');
  });

  test('mountProxyDiagnostics returns false unless the flag is exactly true', () => {
    const c = capture();
    for (const v of [false, undefined, 'true', 1]) {
      expect(mountProxyDiagnostics(express(), { env: { PROXY_DIAGNOSTICS: v }, logger: c.logger })).toBe(false);
    }
    expect(mountProxyDiagnostics(express(), { env: { PROXY_DIAGNOSTICS: true }, logger: c.logger })).toBe(true);
  });
});

describe('enabled: normal and forged X-Forwarded-For chains (supertest socket = loopback)', () => {
  test('startup warning is logged once when enabled', () => {
    const c = capture();
    appWith({ trustProxy: 1, logger: c.logger });
    const warn = c.lines().filter((l) => /proxy diagnostics ENABLED/.test(l.msg));
    expect(warn).toHaveLength(1);
    expect(warn[0].trustProxy).toBe(1);
  });

  // [name, TRUST_PROXY, X-Forwarded-For, expected classes, expected req.ip source, expected req.ip class]
  test.each([
    ['no header', 1, undefined, [], 'socket', 'loopback'],
    ['normal, one platform hop, TRUST_PROXY=1 (too low)', 1, `${VISITOR}, ${EDGE}`, ['public', 'private'], 'xff-1', 'private'],
    ['normal, one platform hop, TRUST_PROXY=2', 2, `${VISITOR}, ${EDGE}`, ['public', 'private'], 'xff-2', 'public'],
    ['forged 1 entry, TRUST_PROXY=1', 1, `${FORGED_1}, ${VISITOR}, ${EDGE}`, ['doc', 'public', 'private'], 'xff-1', 'private'],
    ['forged 1 entry, TRUST_PROXY=2', 2, `${FORGED_1}, ${VISITOR}, ${EDGE}`, ['doc', 'public', 'private'], 'xff-2', 'public'],
    ['forged 2 entries, TRUST_PROXY=2', 2, `${FORGED_1}, ${FORGED_2}, ${VISITOR}, ${EDGE2}`, ['doc', 'doc', 'public', 'private'], 'xff-2', 'public'],
    // The dangerous case the diagnostic must expose: the platform did NOT append the visitor.
    ['platform does not append visitor, TRUST_PROXY=2 → spoofed', 2, `${FORGED_1}, ${EDGE}`, ['doc', 'private'], 'xff-2', 'doc'],
    ['two platform hops, TRUST_PROXY=2 (too low)', 2, `${VISITOR}, ${EDGE}, ${EDGE2}`, ['public', 'private', 'private'], 'xff-2', 'private'],
    ['TRUST_PROXY=0 ignores the header', 0, `${FORGED_1}, ${VISITOR}`, ['doc', 'public'], 'socket', 'loopback'],
    ['junk entries', 1, `unknown, <script>, ${EDGE}`, ['invalid', 'invalid', 'private'], 'xff-1', 'private'],
  ])('%s', async (_name, trustProxy, xff, classes, source, ipClass) => {
    const c = capture();
    const res = await login(appWith({ trustProxy, logger: c.logger }), xff);
    expect(res.status).toBe(401); // the login itself is unaffected
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
    const [d] = c.diag();
    expect(d).toMatchObject({
      trustProxy,
      xffCount: classes.length,
      xffClasses: classes,
      xffTruncated: false,
      socketClass: 'loopback',
      reqIpSource: source,
      reqIpClass: ipClass,
    });
    expectNoRawAddresses(c.raw);
  });

  test('other client-IP headers: presence only, never values', async () => {
    const c = capture();
    await login(appWith({ trustProxy: 1, logger: c.logger }), `${VISITOR}, ${EDGE}`, {
      'X-Real-IP': VISITOR,
      'True-Client-IP': FORGED_1,
      Forwarded: `for=${FORGED_2}`,
      'CloudFront-Viewer-Address': `${VISITOR}:46532`,
    });
    const [d] = c.diag();
    expect(d.otherHeaders).toEqual({
      forwarded: true,
      'x-real-ip': true,
      'true-client-ip': true,
      'cf-connecting-ip': false,
      'cloudfront-viewer-address': true,
      'x-envoy-external-address': false,
      via: false,
    });
    expectNoRawAddresses(c.raw);
  });

  test('platform request ids are logged only when they look like ids', async () => {
    const c = capture();
    const app = appWith({ trustProxy: 1, logger: c.logger });
    await login(app, EDGE, { 'Rndr-Id': '8ebfa3c3-8929-4885', 'X-Amzn-Trace-Id': 'Root=1-67891233-abcdef012345678912345678' });
    await login(app, EDGE, { 'Rndr-Id': `${VISITOR} x`, 'X-Amzn-Trace-Id': `<b>${FORGED_1}</b>` });
    const [ok, bad] = c.diag();
    expect(ok.rndrId).toBe('8ebfa3c3-8929-4885');
    expect(ok.amznTraceId).toBe('Root=1-67891233-abcdef012345678912345678');
    expect(bad.rndrId).toBeUndefined();
    expect(bad.amznTraceId).toBeUndefined();
    expectNoRawAddresses(c.raw);
  });

  test('X-Amzn-Trace-Id with an IP-like (dotted) value is dropped (review fix 1)', async () => {
    const c = capture();
    const app = appWith({ trustProxy: 1, logger: c.logger });
    for (const v of [`Root=${VISITOR}`, `Root=1-67891233-abcdef012345678912345678;Self=${EDGE}`, VISITOR, 'Root=1.2']) {
      await login(app, EDGE, { 'X-Amzn-Trace-Id': v });
    }
    for (const d of c.diag()) expect(d.amznTraceId).toBeUndefined();
    expectNoRawAddresses(c.raw);
    expect(c.raw.join('')).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  test('X-Forwarded-For: normal header is not truncated (review fix 2)', async () => {
    const c = capture();
    const xff = [FORGED_1, ...Array(MAX_XFF_CLASSES - 2).fill(VISITOR), EDGE].join(', '); // exactly 20 entries
    await login(appWith({ trustProxy: 1, logger: c.logger }), xff);
    const [d] = c.diag();
    expect(d.xffCount).toBe(MAX_XFF_CLASSES);
    expect(d.xffClasses).toHaveLength(MAX_XFF_CLASSES);
    expect(d.xffClasses[0]).toBe('doc');
    expect(d.xffTruncated).toBe(false);
  });

  test('X-Forwarded-For: oversized header keeps the exact count, logs only the last 20 classes (review fix 2)', async () => {
    const c = capture();
    const total = 8000;
    const xff = [...Array(total - 2).fill('a'), VISITOR, EDGE].join(',');
    const res = await login(appWith({ trustProxy: 2, logger: c.logger }), xff);
    expect(res.status).toBe(401);
    const [d] = c.diag();
    expect(d.xffCount).toBe(total);
    expect(d.xffTruncated).toBe(true);
    expect(d.xffClasses).toHaveLength(MAX_XFF_CLASSES);
    expect(d.xffClasses.slice(-2)).toEqual(['public', 'private']);
    expect(d.reqIpSource).toBe('xff-2');
    const line = c.raw.find((l) => l.includes('"proxy diagnostics"'));
    expect(line.length).toBeLessThan(2000);
    expectNoRawAddresses(c.raw);
  });

  test('never logs the body, cookies, CSRF token or credentials', async () => {
    const c = capture();
    await login(appWith({ trustProxy: 1, logger: c.logger }), `${VISITOR}, ${EDGE}`, {
      Cookie: 'fa_admin_sid=secret-cookie-value',
      'X-CSRF-Token': 'secret-csrf-value',
      'User-Agent': 'agent-marker',
    });
    const text = c.raw.join('');
    for (const s of ['secret-cookie-value', 'secret-csrf-value', 'agent-marker', BODY.email, BODY.password]) {
      expect(text).not.toContain(s);
    }
  });

  test('only POST to the exact login path is logged', async () => {
    const c = capture();
    const app = appWith({ trustProxy: 1, logger: c.logger });
    await request(app).get(LOGIN_PATH).set('X-Forwarded-For', EDGE);
    await request(app).post('/api/v1/admin/auth/logout').set('X-Forwarded-For', EDGE).send({});
    await request(app).post('/api/contact').set('X-Forwarded-For', EDGE).send({});
    await request(app).get('/health').set('X-Forwarded-For', EDGE);
    expect(c.diag()).toEqual([]);
    await login(app, EDGE);
    expect(c.diag()).toHaveLength(1);
  });
});

describe('safety limits', () => {
  test('at most maxEvents lines per process, then one warning', () => {
    const c = capture();
    const mw = proxyDiagnostics({ logger: c.logger, maxEvents: 3 });
    const app = express();
    app.set('trust proxy', 1);
    const next = jest.fn();
    for (let i = 0; i < 5; i += 1) {
      mw({ id: `r${i}`, app, ip: '127.0.0.1', headers: {}, socket: { remoteAddress: '127.0.0.1' }, get: () => undefined }, {}, next);
    }
    expect(next).toHaveBeenCalledTimes(5);
    expect(c.diag()).toHaveLength(3);
    expect(c.lines().filter((l) => /event limit reached/.test(l.msg))).toHaveLength(1);
  });

  test('a failure inside the diagnostic never blocks the request', () => {
    const throwing = { info: () => { throw new Error('logger down'); }, warn: () => {} };
    const next = jest.fn();
    proxyDiagnostics({ logger: throwing })({ id: 'r', app: express(), headers: {}, socket: {}, get: () => undefined }, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
