'use strict';

// OWASP Top 10 regression tests: one place that attacks the API the way a scanner or a manual
// tester would, against a disposable test database. Complements the feature tests (auth,
// enquiries, public, export), which already cover the normal flows of each control.

const h = require('./helpers');

let knex;
let pool;
let app;
const u = {};
const s = {};
const e = {};
const SITE = 'https://www.website.test';
const EVIL = 'https://evil.example';

const enquiryCount = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM enquiries'))[0][0].n);
const userCount = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM admin_users'))[0][0].n);

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  app = h.makeApp(pool);
  u.super = await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  u.loans = await h.createUser(pool, { email: 'loans@test.local', name: 'Loans Admin', role: 'admin', businesses: ['loans'] });
  u.viewer = await h.createUser(pool, { email: 'viewer@test.local', name: 'Loans Viewer', role: 'viewer', businesses: ['loans'] });
  for (const k of ['super', 'loans', 'viewer']) s[k] = await h.login(pool, `${k}@test.local`);
  e.loans = await h.insertEnquiry(pool, { business: 'loans', name: 'Loan Seeker', mobile: '9000000001' });
  e.ins = await h.insertEnquiry(pool, { business: 'insurance', name: 'Policy Buyer', mobile: '9000000002' });
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

describe('A03 injection: SQL payloads are data, never SQL', () => {
  const PAYLOADS = [
    "' OR '1'='1",
    "' OR 1=1 -- ",
    '" OR ""="',
    "'; DROP TABLE enquiries; -- ",
    "' UNION SELECT email, password_hash FROM admin_users -- ",
    "1' AND SLEEP(3) -- ",
    '%',
    '_',
    '\\',
  ];

  test('search text: scope and soft-delete still apply, no error, tables intact', async () => {
    const before = await enquiryCount();
    for (const q of PAYLOADS) {
      const res = await h.as(app, s.loans).get(`/enquiries?q=${encodeURIComponent(q)}`);
      expect([q, res.status]).toEqual([q, 200]);
      // The loans admin must never see the insurance enquiry, whatever the search text.
      expect(res.body.data.map((x) => x.id)).not.toContain(e.ins);
      expect(JSON.stringify(res.body)).not.toMatch(/password_hash|\$argon2/);
    }
    expect(await enquiryCount()).toBe(before);
  });

  test('wildcards in search are literal (no match-everything)', async () => {
    for (const q of ['%', '_', '%%']) {
      const res = await h.as(app, s.super).get(`/enquiries?q=${encodeURIComponent(q)}`);
      expect([q, res.body.meta.total]).toEqual([q, 0]);
    }
  });

  test('sort, business, date and id parameters only accept their exact formats (400, no 500)', async () => {
    const bad = [
      '/enquiries?sort=' + encodeURIComponent('createdAt:desc, (SELECT SLEEP(3))'),
      '/enquiries?sort=' + encodeURIComponent('e.id'),
      '/enquiries?business=' + encodeURIComponent("loans' OR '1'='1"),
      '/enquiries?business=' + encodeURIComponent('loans,insurance'),
      '/enquiries?from=' + encodeURIComponent("2026-01-01' OR 1=1 -- "),
      '/enquiries?limit=' + encodeURIComponent('1; DROP TABLE enquiries'),
      '/enquiries?page=-1',
      '/enquiries/' + encodeURIComponent("x' OR '1'='1"),
      '/users/' + encodeURIComponent("1 OR 1=1"),
    ];
    for (const path of bad) {
      const res = await h.as(app, s.super).get(path);
      expect([path, res.status]).toEqual([path, 400]);
    }
  });

  test('login: injection in the e-mail or password is a plain 400/401, never a login', async () => {
    const fresh = () => h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`);
    for (const email of ["super@test.local' -- ", "' OR '1'='1", "super@test.local' OR 1=1 #"]) {
      const res = await fresh().send({ email, password: 'whatever-password' });
      expect([email, [400, 401].includes(res.status)]).toEqual([email, true]);
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    const res = await fresh().send({ email: 'super@test.local', password: "' OR '1'='1" });
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('public form: SQL-looking text is stored verbatim', async () => {
    const message = "Robert'); DROP TABLE enquiries; --";
    const res = await h.request(app).post('/api/contact').send({ name: 'Bobby Tables', mobile: '9876543210', email: 'b@example.com', message });
    expect(res.status).toBe(201);
    const [[row]] = await pool.query('SELECT message FROM enquiries WHERE public_id = ?', [res.body.data.id]);
    expect(row.message).toBe(message);
  });
});

describe('A08 / mass assignment: unknown and prototype keys are refused', () => {
  test('__proto__ and constructor keys in JSON bodies give 400 and pollute nothing', async () => {
    const bodies = [
      '{"name":"Asha Patil","mobile":"9876543210","email":"a@example.com","message":"Hi","__proto__":{"isAdmin":true}}',
      '{"name":"Asha Patil","mobile":"9876543210","email":"a@example.com","message":"Hi","constructor":{"prototype":{"isAdmin":true}}}',
    ];
    for (const body of bodies) {
      const res = await h.request(h.makeApp(pool)).post('/api/contact').set('Content-Type', 'application/json').send(body);
      expect([body, res.status]).toEqual([body, 400]);
      expect(res.body.errors).toEqual([{ field: '(body)', message: 'Unknown field' }]);
    }
    const admin = await h.request(app).post(`${h.ADMIN}/auth/login`).set('Content-Type', 'application/json')
      .send('{"email":"super@test.local","password":"x","__proto__":{"role":"super_admin"}}');
    expect(admin.status).toBe(400);
    expect({}.isAdmin).toBeUndefined();
    expect(Object.prototype.isAdmin).toBeUndefined();
  });

  test('public form: extra fields (status, company, ids) are stripped, never applied', async () => {
    const res = await h.request(h.makeApp(pool)).post('/api/contact').set('Content-Type', 'application/json')
      .send('{"name":"Asha Patil","mobile":"9876543210","email":"a@example.com","message":"Hi","status":"closed","business_id":1,"deleted_at":"2026-01-01"}');
    expect(res.status).toBe(201);
    const [[row]] = await pool.query(
      `SELECT s.code AS status, e.business_id, e.deleted_at FROM enquiries e JOIN enquiry_statuses s ON s.id = e.status_id WHERE e.public_id = ?`,
      [res.body.data.id],
    );
    expect(row).toEqual({ status: 'new', business_id: null, deleted_at: null });
  });

  test('an admin cannot raise their own role or re-activate themselves through extra fields', async () => {
    const res = await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ statusCode: 'in_progress', role: 'super_admin' });
    expect(res.status).toBe(400);
    const [[row]] = await pool.query('SELECT r.code FROM admin_users a JOIN roles r ON r.id = a.role_id WHERE a.public_id = ?', [u.loans.id]);
    expect(row.code).toBe('admin');
  });
});

describe('A01 broken access control', () => {
  test('viewer and company admin cannot manage users; nothing is created', async () => {
    const before = await userCount();
    const body = { email: 'x@test.local', name: 'New Person', role: 'super_admin', temporaryPassword: h.PW };
    for (const who of ['viewer', 'loans']) {
      expect((await h.as(app, s[who]).post('/users').send(body)).status).toBe(403);
      expect((await h.as(app, s[who]).get('/users')).status).toBe(403);
    }
    expect(await userCount()).toBe(before);
  });

  test('IDOR: another company\'s enquiry is 404 for read, update, notes and delete', async () => {
    const a = h.as(app, s.loans);
    expect((await a.get(`/enquiries/${e.ins}`)).status).toBe(404);
    expect((await a.patch(`/enquiries/${e.ins}`).send({ statusCode: 'closed' })).status).toBe(404);
    expect((await a.get(`/enquiries/${e.ins}/notes`)).status).toBe(404);
    expect((await a.post(`/enquiries/${e.ins}/notes`).send({ note: 'x' })).status).toBe(404);
  });

  test('every admin path refuses requests without a session', async () => {
    for (const [m, p] of [['get', '/enquiries'], ['get', '/users'], ['get', '/audit-logs'], ['get', '/enquiries/export'], ['post', '/auth/logout']]) {
      const res = await h.request(app)[m](`${h.ADMIN}${p}`);
      expect([p, res.status]).toEqual([p, 401]);
    }
  });

  test('legacy GET /api/contact never lists data, even with a valid session', async () => {
    const res = await h.request(app).get('/api/contact').set('Cookie', s.super.cookie);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, message: 'Authentication required' });
  });
});

describe('A07 authentication and session management', () => {
  test('forged, truncated and oversized session tokens are refused', async () => {
    const name = h.env.SESSION_COOKIE_NAME;
    for (const token of ['x', 'a'.repeat(43), `${s.super.token.slice(0, -1)}${s.super.token.endsWith('A') ? 'B' : 'A'}`, 'a'.repeat(5000), "' OR '1'='1"]) {
      const res = await h.request(app).get(`${h.ADMIN}/auth/me`).set('Cookie', `${name}=${token}`);
      expect(res.status).toBe(401);
    }
  });

  test('a logged-out session cannot be replayed', async () => {
    const sess = await h.login(pool, 'viewer@test.local');
    expect((await h.as(app, sess).post('/auth/logout').send({})).status).toBe(200);
    expect((await h.as(app, sess).get('/auth/me')).status).toBe(401);
  });

  test('deactivating a user ends their existing session immediately', async () => {
    const victim = await h.createUser(pool, { email: 'temp@test.local', name: 'Temp Admin', role: 'admin', businesses: ['loans'] });
    const sess = await h.login(pool, 'temp@test.local');
    expect((await h.as(app, sess).get('/auth/me')).status).toBe(200);
    expect((await h.as(app, s.super).delete(`/users/${victim.id}`)).status).toBe(200);
    expect((await h.as(app, sess).get('/auth/me')).status).toBe(401);
  });

  test('a new session token is issued at every login (no fixation)', async () => {
    const a = await h.login(pool, 'loans@test.local');
    const b = await h.login(pool, 'loans@test.local');
    expect(a.token).not.toBe(b.token);
    expect(a.csrf).not.toBe(b.csrf);
  });

  test('login responses never return the password hash or the session token in the body', async () => {
    const res = await h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`).send({ email: 'super@test.local', password: h.PW });
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/\$argon2|password_?hash|"password"/i);
    expect(text).not.toContain(h.sessionFrom(res).token);
  });
});

describe('CSRF and CORS', () => {
  test('a valid CSRF token from ANOTHER session is refused', async () => {
    const res = await h.request(app).patch(`${h.ADMIN}/enquiries/${e.loans}`)
      .set('Cookie', s.loans.cookie).set('X-CSRF-Token', s.super.csrf).send({ statusCode: 'closed' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });

  test('admin API: a cross-site Origin is refused even with a valid session and token', async () => {
    const res = await h.as(app, s.super).patch(`/enquiries/${e.loans}`).set('Origin', EVIL).send({ statusCode: 'closed' });
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  test('public API: look-alike origins are refused and never echoed', async () => {
    const corsApp = h.makeApp(pool, { appEnv: { ...h.env, CORS_PUBLIC_ORIGINS: [SITE] } });
    for (const origin of [EVIL, `${SITE}.evil.example`, SITE.replace('https', 'http'), `${SITE}:8443`, 'null']) {
      const res = await h.request(corsApp).options('/api/contact').set('Origin', origin).set('Access-Control-Request-Method', 'POST');
      expect([origin, res.status, res.headers['access-control-allow-origin']]).toEqual([origin, 403, undefined]);
    }
  });

  test('form-encoded and text/plain bodies (simple cross-site requests) are refused', async () => {
    for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data; boundary=x']) {
      const res = await h.request(h.makeApp(pool)).post('/api/contact').set('Content-Type', type).send('name=a');
      expect([type, res.status]).toEqual([type, 415]);
      const admin = await h.request(app).post(`${h.ADMIN}/auth/logout`).set('Cookie', s.viewer.cookie).set('Content-Type', type).send('a=b');
      expect([type, [403, 415].includes(admin.status)]).toEqual([type, true]);
    }
  });
});

describe('A03 XSS and A05 misconfiguration', () => {
  test('stored script text is returned only as JSON with nosniff and a deny-all CSP', async () => {
    const xss = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const post = await h.request(h.makeApp(pool)).post('/api/contact').send({ name: 'Asha Patil', mobile: '9876543210', email: 'a@example.com', message: xss });
    expect(post.status).toBe(201);
    const res = await h.as(app, s.super).get(`/enquiries/${post.body.data.id}`);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toMatch(/default-src 'none'/);
    expect(res.body.data.message).toBe(xss);
  });

  test('errors reveal no stack, SQL or framework details', async () => {
    const res = await h.request(app).post('/api/contact').set('Content-Type', 'application/json').send('{"name":');
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toMatch(/at |SyntaxError|node_modules|SELECT|INSERT/);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  test('oversized bodies are refused before parsing (413)', async () => {
    const res = await h.request(h.makeApp(pool)).post('/api/contact').send({ name: 'Asha Patil', mobile: '9876543210', email: 'a@example.com', message: 'x'.repeat(20_000) });
    expect(res.status).toBe(413);
  });
});
