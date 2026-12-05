'use strict';

const request = require('supertest');
const { createApp } = require('../../src/app');
const { createLogger } = require('../../src/lib/logger');

const env = { TRUST_PROXY: 0 };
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

  test('healthz ok when the database answers', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  test('healthz 503 without leaking details when the database is down', async () => {
    const res = await request(createApp({ env, logger, pool: downPool })).get('/healthz');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable' });
    expect(res.text).not.toContain('10.0.0.1');
  });

  test('unknown routes return JSON 404', async () => {
    const res = await request(app).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, message: 'Not found' });
  });

  test('legacy routes are not served yet (added in Phase 4)', async () => {
    expect((await request(app).post('/api/contact').send({})).status).toBe(404);
  });
});
