'use strict';

const request = require('supertest');
const { createApp, HEALTH_DB_TIMEOUT_MS } = require('../../src/app');
const { createLogger } = require('../../src/lib/logger');

const env = { TRUST_PROXY: 0, SESSION_COOKIE_NAME: 'fa_admin_sid', CORS_ADMIN_ORIGINS: [], CORS_PUBLIC_ORIGINS: [] };
const logger = createLogger({ level: 'silent' });
const okPool = { query: jest.fn().mockResolvedValue([[{ 1: 1 }]]) };
const downPool = { query: jest.fn().mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1'), { code: 'ECONNREFUSED' })) };

describe('app foundation', () => {
  const app = createApp({ env, logger, pool: okPool });

  test('GET / keeps the legacy text', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toBe('Backend Running');
  });

  test('security headers set, framework not disclosed', async () => {
    const res = await request(app).get('/');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('health ok when the database answers (design §4.3)', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok' });
  });

  test('health 503 without leaking details when the database is down', async () => {
    const res = await request(createApp({ env, logger, pool: downPool })).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'error', db: 'unavailable' });
    expect(res.text).not.toContain('10.0.0.1');
  });

  test('health answers 503 promptly when the database check hangs (pool exhausted or database stalled)', async () => {
    const lines = [];
    const destination = { write: (chunk) => lines.push(JSON.parse(chunk)) };
    const hangingPool = { query: jest.fn(() => new Promise(() => {})) };
    const app2 = createApp({ env, logger: createLogger({ level: 'warn', destination }), pool: hangingPool, healthTimeoutMs: 50 });
    const started = Date.now();
    const res = await request(app2).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'error', db: 'unavailable' });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(lines.find((l) => l.msg === 'health check: database unavailable')).toMatchObject({ code: 'HEALTH_TIMEOUT' });
  });

  test('the default health-check timeout is a few seconds', () => {
    expect(HEALTH_DB_TIMEOUT_MS).toBe(3000);
  });

  test('unknown routes return JSON 404', async () => {
    const res = await request(app).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, message: 'Not found' });
  });

  test('legacy GET /api/contact always 401 with no data (C9, AS10)', async () => {
    const res = await request(app).get('/api/contact');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, message: 'Authentication required' });
  });

  test('POST /api/contact is served: validation runs before any database access (Phase 4)', async () => {
    okPool.query.mockClear();
    const res = await request(app).post('/api/contact').send({});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, message: 'Validation failed' });
    expect(okPool.query).not.toHaveBeenCalled();
  });

  test('other methods on the public paths are not served', async () => {
    expect((await request(app).get('/api/v1/enquiries')).status).toBe(404);
    expect((await request(app).put('/api/contact').send({})).status).toBe(404);
  });

  test('SMS is switched off in code: no SMS service can send, even with FAST2SMS_API_KEY set', () => {
    const { SECURITY } = require('../../src/config/security');
    const { createSmsFromEnv } = require('../../src/modules/sms/service');
    expect(SECURITY.sms.sendingEnabled).toBe(false);
    expect(createSmsFromEnv(env, { pool: okPool, logger })).toMatchObject({ enabled: false, skipReason: 'sms_disabled' });
    expect(createSmsFromEnv({ ...env, FAST2SMS_API_KEY: 'k' }, { pool: okPool, logger })).toMatchObject({ enabled: false, skipReason: 'sms_disabled' });
  });

  test('when SMS is switched back on: no key → disabled (no_api_key); a key → enabled', () => {
    const { createSmsFromEnv } = require('../../src/modules/sms/service');
    const on = { pool: okPool, logger, sendingEnabled: true };
    expect(createSmsFromEnv(env, on)).toMatchObject({ enabled: false, skipReason: 'no_api_key' });
    expect(createSmsFromEnv({ ...env, FAST2SMS_API_KEY: 'k' }, on)).toMatchObject({ enabled: true, skipReason: null });
  });

  test('API content security policy is exactly the strict API policy (no merged website defaults)', async () => {
    const res = await request(app).get('/');
    expect(res.headers['content-security-policy']).toBe("default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'");
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toMatch(/^max-age=\d+/);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
