'use strict';

// Public enquiry endpoint (§4.4, AS8), its CORS policy, the rate limiters and the app wiring
// (health check, headers, fallbacks). Database and SMS are fakes; no MySQL server is used.
const express = require('express');
const request = require('supertest');
const { publicRouter, ENQUIRY_PATHS } = require('../../src/routes/public');
const { publicCors } = require('../../src/middlewares/publicCors');
const { loginLimiter, adminApiLimiter, csvExportLimiter, publicEnquiryLimiter, hashIp, PUBLIC_LIMIT_MESSAGE } = require('../../src/middlewares/rateLimiters');
const { httpLogger } = require('../../src/middlewares/httpLogger');
const { createApp, HEALTH_DB_TIMEOUT_MS } = require('../../src/app');
const { errorHandler } = require('../../src/middlewares/errorHandler');
const { fakeDb, rows, ok, silentLogger } = require('./support/fakeDb');

const SITE = 'https://advisor-group-company.netlify.app';
const VALID = { name: 'Ravi Kumar', mobile: '9876543210', email: 'Ravi@Example.com', interest: 'Loans', subject: '', message: 'Please call me' };

function submissionDb({ duplicate = null } = {}) {
  return fakeDb([
    ['FROM businesses WHERE is_active = TRUE', rows({ id: 4, slug: 'loans', name: 'Loans' })],
    ['SELECT public_id, created_at FROM enquiries', duplicate ? rows(duplicate) : rows()],
    ['INSERT INTO enquiries', ok(1, 101)],
    ['INSERT INTO sms_notifications', ok(1, 202)],
    ['SELECT created_at FROM enquiries WHERE id = ?', rows({ created_at: '2026-12-23T10:00:00.000Z' })],
  ]);
}

function publicApp({ pool = submissionDb(), sms = { enabled: true, skipReason: null, dispatchSoon: jest.fn() }, logger = silentLogger() } = {}) {
  const app = express();
  app.use((req, res, next) => ((req.id = 'req-1'), next()));
  app.use(publicRouter({ env: { CORS_PUBLIC_ORIGINS: [SITE] }, pool, logger, sms }));
  app.use(errorHandler(logger));
  return { app, pool, sms, logger };
}

describe('POST /api/v1/enquiries and /api/contact', () => {
  test('both paths are served', () => {
    expect(ENQUIRY_PATHS).toEqual(['/api/contact', '/api/v1/enquiries']);
  });

  test.each(ENQUIRY_PATHS)('%s: a valid enquiry → 201 with id and time only; SMS dispatched after the response', async (path) => {
    const { app, pool, sms, logger } = publicApp();
    const res = await request(app).post(path).set('Origin', SITE).send(VALID);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, data: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), createdAt: '2026-12-23T10:00:00.000Z' } });
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
    // Normalised by the backend validation before saving.
    expect(pool.find('INSERT INTO enquiries')[0].params.slice(2)).toEqual(['Ravi Kumar', '9876543210', 'ravi@example.com', null, 'Please call me']);
    expect(sms.dispatchSoon).toHaveBeenCalledWith(202);
    expect(logger.info).toHaveBeenCalledWith({ reqId: 'req-1', enquiryId: res.body.data.id, assigned: true }, 'enquiry received');
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/Ravi|9876543210/);
  });

  test('SMS disabled: the enquiry is saved with a skipped outbox row and nothing is dispatched', async () => {
    const { app, pool, sms } = publicApp({ sms: { enabled: false, skipReason: 'sms_disabled', dispatchSoon: jest.fn() } });
    expect((await request(app).post('/api/v1/enquiries').send(VALID)).status).toBe(201);
    expect(pool.find('INSERT INTO sms_notifications')[0].params.slice(3)).toEqual(['skipped', 'sms_disabled']);
    expect(sms.dispatchSoon).not.toHaveBeenCalled();
  });

  test('a resubmission of a recent identical enquiry returns the saved id: nothing saved, no SMS (B4)', async () => {
    const { app, pool, sms, logger } = publicApp({ pool: submissionDb({ duplicate: { public_id: 'e-old', created_at: 'then' } }) });
    const res = await request(app).post('/api/v1/enquiries').send(VALID);
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({ id: 'e-old', createdAt: 'then' });
    expect(pool.find('INSERT')).toHaveLength(0);
    expect(sms.dispatchSoon).not.toHaveBeenCalled();
    expect(logger.info.mock.calls[0][1]).toMatch(/resubmitted/);
  });

  test('field errors → 400 per field, nothing saved', async () => {
    const { app, pool } = publicApp();
    const res = await request(app).post('/api/v1/enquiries').send({ ...VALID, mobile: '12345', email: '' });
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e) => e.field).sort()).toEqual(['email', 'mobile']);
    expect(pool.calls).toHaveLength(0);
  });

  test('extra fields (status, ids) are stripped, never stored', async () => {
    const { app, pool } = publicApp();
    expect((await request(app).post('/api/v1/enquiries').send({ ...VALID, status: 'closed', business_id: 1 })).status).toBe(201);
    expect(JSON.stringify(pool.find('INSERT INTO enquiries')[0].params)).not.toContain('closed');
  });

  test('a form-encoded body (simple cross-site request) → 415; malformed JSON → 400; oversized → 413', async () => {
    const { app } = publicApp();
    expect((await request(app).post('/api/v1/enquiries').type('form').send('name=x')).status).toBe(415);
    expect((await request(app).post('/api/v1/enquiries').type('json').send('{"name":')).status).toBe(400);
    expect((await request(app).post('/api/v1/enquiries').send({ ...VALID, message: 'x'.repeat(17 * 1024) })).status).toBe(413);
  });

  test('a disallowed Origin → 403 before anything is parsed or saved', async () => {
    const { app, pool } = publicApp();
    const res = await request(app).post('/api/v1/enquiries').set('Origin', 'https://evil.example').send(VALID);
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(pool.calls).toHaveLength(0);
  });

  test('the 6th enquiry from one address within 10 minutes → 429 with the fixed message, nothing saved', async () => {
    const { app, pool, logger } = publicApp();
    for (let i = 0; i < 5; i += 1) expect((await request(app).post('/api/v1/enquiries').send({ ...VALID, message: `m${i}` })).status).toBe(201);
    const res = await request(app).post('/api/v1/enquiries').send(VALID);
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ success: false, message: PUBLIC_LIMIT_MESSAGE, requestId: 'req-1' });
    expect(pool.find('INSERT INTO enquiries')).toHaveLength(5);
    const [fields, msg] = logger.warn.mock.calls[0];
    expect(msg).toBe('public enquiry rate limit exceeded');
    expect(fields.ipHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(fields)).not.toMatch(/127\.0\.0\.1|::1/); // the address itself is never logged
  });
});

describe('public CORS (exact origins only)', () => {
  const run = async (method, headers) => {
    const app = express();
    app.all('/x', publicCors([SITE]), (req, res) => res.json({ reached: true }));
    let r = request(app)[method === 'OPTIONS' ? 'options' : 'post']('/x');
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    return r;
  };

  test('no Origin (server-side client): POST continues, a preflight is answered 204 without CORS headers', async () => {
    expect((await run('POST', {})).body).toEqual({ reached: true });
    const pre = await run('OPTIONS', {});
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('allowed origin: echoed exactly, Vary: Origin', async () => {
    const res = await run('POST', { Origin: SITE });
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
    expect(res.headers.vary).toMatch(/Origin/);
  });

  test('preflight for POST: allowed method and header only, cached 10 minutes', async () => {
    const res = await run('OPTIONS', { Origin: SITE, 'Access-Control-Request-Method': 'post' });
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-methods']).toBe('POST');
    expect(res.headers['access-control-allow-headers']).toBe('Content-Type');
    expect(res.headers['access-control-max-age']).toBe('600');
  });

  test.each([['DELETE'], ['']])('preflight for method "%s" → 403', async (m) => {
    const headers = { Origin: SITE };
    if (m) headers['Access-Control-Request-Method'] = m;
    const res = await run('OPTIONS', headers);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('METHOD_NOT_ALLOWED');
  });

  test.each([`${SITE}.evil.example`, 'http://advisor-group-company.netlify.app', `${SITE}/`, 'null'])('look-alike origin %s → 403, never echoed', async (origin) => {
    const res = await run('POST', { Origin: origin });
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(origin);
  });
});

describe('admin rate limiters (AS8)', () => {
  const limited = async (limiter, count, setup) => {
    const app = express();
    app.use((req, res, next) => ((req.id = 'r'), setup(req), next()));
    app.get('/x', limiter, (req, res) => res.json({ ok: true }));
    const statuses = [];
    for (let i = 0; i < count; i += 1) statuses.push((await request(app).get('/x')).status);
    return { statuses, app };
  };

  test('login: 10 per 15 minutes per address, then 429 with a generic message', async () => {
    const { statuses, app } = await limited(loginLimiter(), 11, () => {});
    expect(statuses.filter((s) => s === 200)).toHaveLength(10);
    expect(statuses[10]).toBe(429);
    const res = await request(app).get('/x');
    expect(res.body.message).toBe('Too many login attempts. Please try again later.');
    expect(res.headers['ratelimit-policy']).toBe('10;w=900');
  });

  test('admin API: limited per session, not per address', async () => {
    const limiter = adminApiLimiter();
    let session = 'a';
    const app = express();
    app.use((req, res, next) => ((req.session = { id: session }), next()));
    app.get('/x', limiter, (req, res) => res.json({}));
    for (let i = 0; i < 300; i += 1) await request(app).get('/x');
    expect((await request(app).get('/x')).status).toBe(429);
    session = 'b';
    expect((await request(app).get('/x')).status).toBe(200);
  });

  test('CSV export: 10 per hour per user', async () => {
    let admin = 1;
    const { statuses, app } = await limited(csvExportLimiter(), 11, (req) => (req.admin = { id: admin }));
    expect(statuses[9]).toBe(200);
    expect(statuses[10]).toBe(429);
    expect((await request(app).get('/x')).body.message).toBe('Export limit reached. Please try again later.');
    admin = 2;
    expect((await request(app).get('/x')).status).toBe(200);
  });

  test('IP hashes are stable within a process, short and not reversible to the address', () => {
    expect(hashIp('203.0.113.7')).toBe(hashIp('203.0.113.7'));
    expect(hashIp('203.0.113.7')).not.toBe(hashIp('203.0.113.8'));
    expect(hashIp('203.0.113.7')).toMatch(/^[0-9a-f]{16}$/);
  });

  test('the public limiter is a fresh store per instance', async () => {
    const logger = silentLogger();
    const a = await limited(publicEnquiryLimiter(logger), 6, () => {});
    const b = await limited(publicEnquiryLimiter(logger), 1, () => {});
    expect(a.statuses[5]).toBe(429);
    expect(b.statuses).toEqual([200]);
  });
});

describe('app wiring', () => {
  const env = {
    TRUST_PROXY: false,
    CORS_PUBLIC_ORIGINS: [SITE],
    CORS_ADMIN_ORIGINS: [],
    SESSION_COOKIE_NAME: 'fa_admin',
    PROXY_DIAGNOSTICS: false,
  };
  const sms = { enabled: false, skipReason: 'sms_disabled', dispatchSoon: jest.fn() };
  const build = (pool, logger = silentLogger(), opts = {}) => ({ app: createApp({ env, logger, pool, sms, ...opts }), logger });

  test('GET / is plain text; framework header removed; deny-all CSP and frame protection', async () => {
    const { app } = build(fakeDb([]));
    const res = await request(app).get('/');
    expect(res.text).toBe('Backend Running');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['content-security-policy']).toBe("default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'");
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  test('/health: database answers → 200 ok', async () => {
    const { app } = build(fakeDb([['SELECT 1', rows({ 1: 1 })]]));
    expect((await request(app).get('/health')).body).toEqual({ status: 'ok', db: 'ok' });
  });

  test('/health: database error → 503 and a warning with the code only', async () => {
    const { app, logger } = build(fakeDb([['SELECT 1', Object.assign(new Error('secret host detail'), { code: 'ECONNREFUSED' })]]));
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'error', db: 'unavailable' });
    expect(logger.warn.mock.calls[0][0]).toEqual({ reqId: expect.any(String), code: 'ECONNREFUSED' });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret host detail');
  });

  test('/health: a database that never answers → 503 after the health timeout', async () => {
    expect(HEALTH_DB_TIMEOUT_MS).toBe(3000);
    const { app, logger } = build(fakeDb([['SELECT 1', () => new Promise(() => {})]]), silentLogger(), { healthTimeoutMs: 20 });
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(logger.warn.mock.calls[0][0].code).toBe('HEALTH_TIMEOUT');
  });

  test('legacy GET /api/contact never lists enquiries (401); unknown paths → JSON 404', async () => {
    const { app } = build(fakeDb([]));
    expect((await request(app).get('/api/contact')).status).toBe(401);
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: 'Not found', requestId: expect.any(String) });
  });

  test('every request is logged once with method, path, status and duration, without the query string', async () => {
    const logger = silentLogger();
    const app = express();
    app.use(httpLogger(logger));
    app.get('/p', (req, res) => res.status(204).end());
    await request(app).get('/p?q=ravi%40example.com');
    expect(logger.info).toHaveBeenCalledTimes(1);
    const [fields, msg] = logger.info.mock.calls[0];
    expect(msg).toBe('request');
    expect(fields).toEqual({ reqId: undefined, method: 'GET', path: '/p', status: 204, ms: expect.any(Number) });
  });
});
