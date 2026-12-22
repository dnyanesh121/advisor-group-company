'use strict';

/**
 * Regression tests for findings B6 and B10 of the full testing report.
 *
 * B6: admin API responses carry enquiry data, user records and session state. Every one of
 *     them (success and error, before and after login) must say Cache-Control: no-store.
 *     Before the fix only the CSV export did.
 * B10: a reversed date range (from after to) on the enquiry list, the CSV export and the audit
 *     log returned 200 with an empty result. It is now a 400 validation error naming `from`.
 */

const h = require('./helpers');

let knex;
let pool;
let s;
let enquiryId;

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  s = await h.login(pool, 'super@test.local');
  enquiryId = await h.insertEnquiry(pool, { business: 'loans', name: 'Cache Check', mobile: '9300000001' });
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

function expectNoStore(res, label) {
  // A failing check names the request, so a missing header is easy to trace.
  expect({ label, cacheControl: res.headers['cache-control'], pragma: res.headers.pragma }).toEqual({
    label,
    cacheControl: 'no-store',
    pragma: 'no-cache',
  });
}

describe('B6: every admin response is Cache-Control: no-store', () => {
  test('authenticated data responses (200)', async () => {
    const app = h.makeApp(pool);
    const a = h.as(app, s);
    const cases = [
      ['GET /auth/me', a.get('/auth/me')],
      ['GET /enquiries', a.get('/enquiries')],
      ['GET /enquiries/:id', a.get(`/enquiries/${enquiryId}`)],
      ['GET /enquiries/:id/notes', a.get(`/enquiries/${enquiryId}/notes`)],
      ['GET /users', a.get('/users')],
      ['GET /businesses', a.get('/businesses')],
      ['GET /audit-logs', a.get('/audit-logs')],
      ['GET /enquiries/export', h.downloadExport(app, s)],
    ];
    for (const [label, req] of cases) {
      const res = await req;
      expect({ label, status: res.status }).toEqual({ label, status: 200 });
      expectNoStore(res, label);
    }
  });

  test('a write (PATCH) and its response', async () => {
    const res = await h.as(h.makeApp(pool), s).patch(`/enquiries/${enquiryId}`).send({ statusCode: 'in_progress' });
    expect(res.status).toBe(200);
    expectNoStore(res, 'PATCH /enquiries/:id');
  });

  test('login: success (with its Set-Cookie) and wrong password', async () => {
    const ok = await h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`).send({ email: 'super@test.local', password: h.PW });
    expect(ok.status).toBe(200);
    expect(ok.headers['set-cookie']).toBeDefined();
    expectNoStore(ok, 'login 200');
    const bad = await h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`).send({ email: 'super@test.local', password: 'wrong-password-123' });
    expect(bad.status).toBe(401);
    expectNoStore(bad, 'login 401');
  });

  test('error responses: 400, 401, 403 (origin and CSRF), 404, 415', async () => {
    const app = h.makeApp(pool);
    const cases = [
      ['400 validation', h.as(app, s).get('/enquiries?limit=0'), 400],
      ['401 no session', h.request(app).get(`${h.ADMIN}/auth/me`), 401],
      ['403 foreign origin', h.request(app).get(`${h.ADMIN}/auth/me`).set('Origin', 'https://evil.example'), 403],
      ['403 missing CSRF', h.request(app).patch(`${h.ADMIN}/enquiries/${enquiryId}`).set('Cookie', s.cookie).send({ statusCode: 'new' }), 403],
      ['404 unknown admin path', h.as(app, s).get('/no-such-thing'), 404],
      ['404 unknown enquiry', h.as(app, s).get('/enquiries/00000000-0000-4000-8000-000000000000'), 404],
      ['415 not JSON', h.request(app).post(`${h.ADMIN}/auth/login`).set('Content-Type', 'text/plain').send('x'), 415],
    ];
    for (const [label, req, status] of cases) {
      const res = await req;
      expect({ label, status: res.status }).toEqual({ label, status });
      expectNoStore(res, label);
    }
  });

  test('non-admin responses are unchanged (the header is scoped to the admin API)', async () => {
    const res = await h.request(h.makeApp(pool)).get('/health');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBeUndefined();
  });
});

describe('B10: a reversed date range is a 400, not an empty 200', () => {
  const reversed = [
    'from=2027-03-15&to=2027-03-14',
    'from=2027-03-14T12:00:00Z&to=2027-03-14T11:59:59.999Z',
    'from=2027-03-15T00:00:00%2B05:30&to=2027-03-14', // just past the end of the to-day (IST)
  ];

  test.each([
    ['enquiry list', '/enquiries'],
    ['CSV export', '/enquiries/export'],
  ])('%s: from after to → 400 naming `from`', async (_label, path) => {
    for (const q of reversed) {
      const res = await h.as(h.makeApp(pool), s).get(`${path}?${q}`);
      expect({ q, status: res.status }).toEqual({ q, status: 400 });
      expect(JSON.stringify(res.body)).toContain('`from` must not be after `to`');
      expectNoStore(res, `${path} 400`);
    }
  });

  test('audit log: from after to → 400', async () => {
    for (const q of ['from=2027-03-15&to=2027-03-14', 'from=2027-03-14T12:00:00Z&to=2027-03-14T11:00:00Z']) {
      const res = await h.as(h.makeApp(pool), s).get(`/audit-logs?${q}`);
      expect({ q, status: res.status }).toEqual({ q, status: 400 });
      expect(JSON.stringify(res.body)).toContain('`from` must not be after `to`');
    }
  });

  test('valid ranges still work: equal dates, same instant, one bound only, last moment of the to-day', async () => {
    const ok = [
      'from=2027-03-14&to=2027-03-14',
      'from=2027-03-14T12:00:00Z&to=2027-03-14T12:00:00Z',
      'from=2027-03-14',
      'to=2027-03-14',
      'from=2000-01-01&to=2999-12-31',
    ];
    // Enquiry filters: a date-only `to` covers its whole IST day (src/lib/dateRange.js), so a
    // `from` in its last millisecond is still a valid range. Audit-log bounds are plain instants.
    const enquiryOnly = ['from=2027-03-14T23:59:59.999%2B05:30&to=2027-03-14'];
    for (const q of [...ok, ...enquiryOnly]) {
      for (const path of enquiryOnly.includes(q) ? ['/enquiries'] : ['/enquiries', '/audit-logs']) {
        const res = await h.as(h.makeApp(pool), s).get(`${path}?${q}`);
        expect({ q, path, status: res.status }).toEqual({ q, path, status: 200 });
      }
      const exp = await h.downloadExport(h.makeApp(pool), s, `?${q}`);
      expect({ q, status: exp.status }).toEqual({ q, status: 200 });
    }
    const all = await h.as(h.makeApp(pool), s).get('/enquiries?from=2000-01-01&to=2999-12-31');
    expect(all.body.data.map((x) => x.id)).toContain(enquiryId);
  });
});
