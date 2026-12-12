'use strict';

const f = require('../fixtures');

const crypto = require('node:crypto');
const h = require('./helpers');
const { startSessionSweeper } = require('../../src/jobs/sessionSweeper');

let knex;
let pool;
let app;

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  app = h.makeApp(pool);
  await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  await h.createUser(pool, { email: 'loans@test.local', name: 'Loans Admin', role: 'admin', businesses: ['loans'] });
  await h.createUser(pool, { email: 'temp@test.local', name: 'Temp User', role: 'admin', businesses: ['loans'], mustChangePassword: true });
  const off = await h.createUser(pool, { email: 'off@test.local', name: 'Off User', role: 'viewer', businesses: ['loans'] });
  await pool.query('UPDATE admin_users SET is_active = FALSE WHERE public_id = ?', [off.id]);
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');

describe('login', () => {
  test('success: secure cookie, profile, csrf token; only the token hash is stored', async () => {
    const s = await h.login(pool, 'loans@test.local');
    expect(s.raw).toMatch(/HttpOnly/);
    expect(s.raw).toMatch(/SameSite=Strict/);
    expect(s.raw).toMatch(/Path=\//);
    expect(s.raw).toMatch(/Max-Age=28800/);
    expect(s.token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256-bit
    const d = s.body.data;
    expect(d.user).toMatchObject({ email: 'loans@test.local', name: 'Loans Admin', role: 'admin', mustChangePassword: false });
    expect(d.permissions).toEqual(['enquiries.read', 'enquiries.update', 'enquiries.export']);
    expect(d.businesses).toEqual([{ slug: 'loans', name: 'Loans' }]);
    expect(d.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(s.body)).not.toMatch(/argon2|password_hash|passwordHash/);
    const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM admin_sessions WHERE id = ?', [sha256(s.token)]);
    expect(Number(row.n)).toBe(1);
    const [[plain]] = await pool.query('SELECT COUNT(*) AS n FROM admin_sessions WHERE id = ?', [s.token]);
    expect(Number(plain.n)).toBe(0);
    const [[att]] = await pool.query("SELECT succeeded FROM login_attempts WHERE email = 'loans@test.local' ORDER BY id DESC LIMIT 1");
    expect(att.succeeded).toBe(1);
    expect((await h.auditRows(pool, 'auth.login_success')).length).toBeGreaterThan(0);
  });

  test('wrong password, unknown email and inactive user get the same 401', async () => {
    for (const [email, password] of [['loans@test.local', f.WRONG_PW], ['nobody@test.local', h.PW], ['off@test.local', h.PW]]) {
      const res = await h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`).send({ email, password });
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ success: false, message: 'Invalid email or password' });
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    const reasons = (await h.auditRows(pool, 'auth.login_failed')).map((r) => r.changes.reason);
    expect(reasons).toEqual(expect.arrayContaining(['wrong_password', 'unknown_account', 'inactive']));
  });

  test('user agent is stored truncated to 255 characters', async () => {
    const res = await h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`).set('User-Agent', 'U'.repeat(400)).send({ email: 'loans@test.local', password: h.PW });
    const { token } = h.sessionFrom(res);
    const [[row]] = await pool.query('SELECT CHAR_LENGTH(user_agent) AS n, INET6_NTOA(ip_address) AS ip FROM admin_sessions WHERE id = ?', [sha256(token)]);
    expect(Number(row.n)).toBe(255);
    expect(row.ip).toMatch(/127\.0\.0\.1/);
  });

  test('email is case-insensitive', async () => {
    const res = await h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`).send({ email: ' LOANS@Test.Local ', password: h.PW });
    expect(res.status).toBe(200);
  });

  test('invalid body → 400; unknown fields rejected', async () => {
    const a = h.makeApp(pool);
    expect((await h.request(a).post(`${h.ADMIN}/auth/login`).send({ email: 'x', password: h.PW })).status).toBe(400);
    const res = await h.request(a).post(`${h.ADMIN}/auth/login`).send({ email: 'loans@test.local', password: h.PW, role: 'super_admin' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Validation failed');
  });

  test('a locked account and an unknown account get identical login responses (no enumeration)', async () => {
    await h.createUser(pool, { email: 'enum-lock@test.local', name: 'Enum Lock', role: 'admin', businesses: ['loans'] });
    await h.createUser(pool, { email: 'enum-wrong@test.local', name: 'Enum Wrong', role: 'admin', businesses: ['loans'] });
    const a = h.makeApp(pool);
    for (let i = 1; i <= 5; i++) {
      await h.request(a).post(`${h.ADMIN}/auth/login`).send({ email: 'enum-lock@test.local', password: f.WRONG_PW });
    }
    const strip = (res) => {
      const { requestId, ...body } = res.body;
      expect(requestId).toEqual(expect.any(String));
      return { status: res.status, body, type: res.headers['content-type'], cookie: res.headers['set-cookie'] };
    };
    const cases = [
      ['locked, right password', { email: 'enum-lock@test.local', password: h.PW }],
      ['locked, wrong password', { email: 'enum-lock@test.local', password: f.WRONG_PW }],
      ['unknown account', { email: 'nobody-here@test.local', password: h.PW }],
      ['existing account, wrong password', { email: 'enum-wrong@test.local', password: f.WRONG_PW }],
    ];
    const seen = [];
    for (const [, body] of cases) seen.push(strip(await h.request(a).post(`${h.ADMIN}/auth/login`).send(body)));
    for (const r of seen) expect(r).toEqual(seen[0]);
    expect(seen[0]).toMatchObject({ status: 401, body: { success: false, code: 'INVALID_CREDENTIALS' } });
  });

  // Lockout (AS8, revised for A4): per account + source IP after 5 failures, account-wide after 20.
  const proxied = () => h.makeApp(pool, { appEnv: { ...h.env, TRUST_PROXY: 1 } });
  const attempt = (a, ip, email, pw) => h.request(a).post(`${h.ADMIN}/auth/login`).set('X-Forwarded-For', ip).send({ email, password: pw });
  const reasons = async (publicId) =>
    (await h.auditRows(pool, 'auth.login_failed', publicId)).map((r) => (typeof r.changes === 'string' ? JSON.parse(r.changes) : r.changes).reason);
  const lockScopes = async (publicId) =>
    (await h.auditRows(pool, 'auth.locked', publicId)).map((r) => (typeof r.changes === 'string' ? JSON.parse(r.changes) : r.changes).scope);

  test('5 failures from one address lock the account for that address only (15 min); audited once', async () => {
    const u = await h.createUser(pool, { email: 'src-lock@test.local', name: 'Source Lock', role: 'admin', businesses: ['loans'] });
    const a = proxied();
    for (let i = 1; i <= 5; i++) expect((await attempt(a, '203.0.113.10', 'src-lock@test.local', f.WRONG_PW)).status).toBe(401);
    const blocked = await attempt(a, '203.0.113.10', 'src-lock@test.local', h.PW);
    expect(blocked.status).toBe(401);
    expect(blocked.body.code).toBe('INVALID_CREDENTIALS');
    expect(blocked.headers['set-cookie']).toBeUndefined();
    expect(await lockScopes(u.id)).toEqual(['source']);
    expect((await reasons(u.id)).filter((r) => r === 'source_locked')).toHaveLength(1);
    // The account itself is not locked: the owner signs in from another address.
    const [[row]] = await pool.query("SELECT failed_login_count, locked_until FROM admin_users WHERE email = 'src-lock@test.local'");
    expect(row).toEqual({ failed_login_count: 5, locked_until: null });
    expect((await attempt(a, '198.51.100.20', 'src-lock@test.local', h.PW)).status).toBe(200);
    // Blocked-source attempts do not verify the password and do not count toward the account lock.
    const [[after]] = await pool.query("SELECT failed_login_count FROM admin_users WHERE email = 'src-lock@test.local'");
    expect(after.failed_login_count).toBe(0);
  });

  test('the per-source lock expires after 15 minutes', async () => {
    await h.createUser(pool, { email: 'src-expire@test.local', name: 'Source Expire', role: 'admin', businesses: ['loans'] });
    const a = proxied();
    for (let i = 1; i <= 5; i++) await attempt(a, '203.0.113.11', 'src-expire@test.local', f.WRONG_PW);
    expect((await attempt(a, '203.0.113.11', 'src-expire@test.local', h.PW)).status).toBe(401);
    await pool.query("UPDATE login_attempts SET attempted_at = NOW(3) - INTERVAL 901 SECOND WHERE email = 'src-expire@test.local'");
    expect((await attempt(a, '203.0.113.11', 'src-expire@test.local', h.PW)).status).toBe(200);
  });

  test('a successful login resets the per-source count for that address', async () => {
    await h.createUser(pool, { email: 'src-reset@test.local', name: 'Source Reset', role: 'admin', businesses: ['loans'] });
    const a = proxied();
    for (let i = 1; i <= 4; i++) await attempt(a, '203.0.113.12', 'src-reset@test.local', f.WRONG_PW);
    // Distinct timestamps: the success must be strictly later than the earlier failures.
    await pool.query("UPDATE login_attempts SET attempted_at = attempted_at - INTERVAL 2 SECOND WHERE email = 'src-reset@test.local'");
    expect((await attempt(a, '203.0.113.12', 'src-reset@test.local', h.PW)).status).toBe(200);
    await pool.query("UPDATE login_attempts SET attempted_at = attempted_at - INTERVAL 1 SECOND WHERE email = 'src-reset@test.local'");
    for (let i = 1; i <= 4; i++) await attempt(a, '203.0.113.12', 'src-reset@test.local', f.WRONG_PW);
    expect((await attempt(a, '203.0.113.12', 'src-reset@test.local', h.PW)).status).toBe(200);
  });

  test('unknown accounts are blocked per source the same way (no enumeration)', async () => {
    const a = proxied();
    for (let i = 1; i <= 6; i++) {
      const res = await attempt(a, '203.0.113.13', 'ghost-src@test.local', f.WRONG_PW);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
    }
    const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM login_attempts WHERE email = 'ghost-src@test.local' AND succeeded = FALSE");
    expect(Number(n)).toBe(6);
  });

  test('20 consecutive failures across addresses lock the account everywhere for 15 minutes; unlocks after expiry', async () => {
    const u = await h.createUser(pool, { email: 'acct-lock@test.local', name: 'Account Lock', role: 'admin', businesses: ['loans'] });
    const a = proxied();
    for (let i = 0; i < 20; i++) {
      const res = await attempt(a, `203.0.113.${100 + Math.floor(i / 4)}`, 'acct-lock@test.local', f.WRONG_PW);
      expect(res.status).toBe(401);
    }
    const locked = await attempt(a, '192.0.2.50', 'acct-lock@test.local', h.PW); // a fresh address
    expect(locked.status).toBe(401);
    expect(locked.body.code).toBe('INVALID_CREDENTIALS');
    expect(locked.headers['set-cookie']).toBeUndefined();
    expect((await reasons(u.id)).filter((r) => r === 'locked')).toHaveLength(1);
    expect(await lockScopes(u.id)).toEqual(['account']);
    const [[row]] = await pool.query(
      "SELECT TIMESTAMPDIFF(SECOND, NOW(3), locked_until) AS secs, failed_login_count FROM admin_users WHERE email = 'acct-lock@test.local'",
    );
    expect(Number(row.secs)).toBeGreaterThan(890);
    expect(Number(row.secs)).toBeLessThanOrEqual(900);
    expect(row.failed_login_count).toBe(0);
    await pool.query("UPDATE admin_users SET locked_until = NOW(3) - INTERVAL 1 SECOND WHERE email = 'acct-lock@test.local'");
    expect((await attempt(a, '192.0.2.50', 'acct-lock@test.local', h.PW)).status).toBe(200);
    const [[after]] = await pool.query("SELECT failed_login_count, locked_until FROM admin_users WHERE email = 'acct-lock@test.local'");
    expect(after).toEqual({ failed_login_count: 0, locked_until: null });
  });

  test('login rate limit: 10 per 15 min per IP, then 429 with Retry-After (AS8)', async () => {
    const a = h.makeApp(pool);
    for (let i = 0; i < 10; i++) {
      const res = await h.request(a).post(`${h.ADMIN}/auth/login`).send({ email: 'ratelimit@test.local', password: h.PW });
      expect(res.status).toBe(401);
    }
    const res = await h.request(a).post(`${h.ADMIN}/auth/login`).send({ email: 'ratelimit@test.local', password: h.PW });
    expect(res.status).toBe(429);
    expect(res.body.success).toBe(false);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('a stale argon2 hash is upgraded on successful login', async () => {
    const argon2 = require('argon2');
    const weak = await argon2.hash(h.PW, { type: argon2.argon2id, memoryCost: 8192, timeCost: 1, parallelism: 1 });
    await pool.query("UPDATE admin_users SET password_hash = ? WHERE email = 'super@test.local'", [weak]);
    await h.login(pool, 'super@test.local');
    const [[u]] = await pool.query("SELECT password_hash FROM admin_users WHERE email = 'super@test.local'");
    expect(u.password_hash).toMatch(/m=19456,t=2,p=1/);
  });
});

describe('session handling', () => {
  test('no cookie, garbage cookie, or unknown token → 401 (deny by default)', async () => {
    expect((await h.request(app).get(`${h.ADMIN}/auth/me`)).status).toBe(401);
    expect((await h.request(app).get(`${h.ADMIN}/no-such-route`)).status).toBe(401);
    expect((await h.request(app).get(`${h.ADMIN}/auth/me`).set('Cookie', `${h.env.SESSION_COOKIE_NAME}=short`)).status).toBe(401);
    const fake = crypto.randomBytes(32).toString('base64url');
    expect((await h.request(app).get(`${h.ADMIN}/auth/me`).set('Cookie', `${h.env.SESSION_COOKIE_NAME}=${fake}`)).status).toBe(401);
  });

  test('/auth/me returns the profile and the session csrf token', async () => {
    const s = await h.login(pool, 'loans@test.local');
    const res = await h.as(app, s).get('/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.data.csrfToken).toBe(s.csrf);
    expect((await h.as(app, s).get('/no-such-route')).status).toBe(404);
  });

  test('CSRF token required on non-GET', async () => {
    const s = await h.login(pool, 'loans@test.local');
    const noToken = await h.request(app).post(`${h.ADMIN}/auth/logout`).set('Cookie', s.cookie);
    expect(noToken.status).toBe(403);
    expect(noToken.body.code).toBe('CSRF_INVALID');
    const wrong = await h.request(app).post(`${h.ADMIN}/auth/logout`).set('Cookie', s.cookie).set('X-CSRF-Token', 'x'.repeat(43));
    expect(wrong.status).toBe(403);
  });

  test('a present Origin must be allowlisted (empty in this phase)', async () => {
    const s = await h.login(pool, 'loans@test.local');
    const res = await h.as(app, s).get('/auth/me').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ORIGIN_NOT_ALLOWED');
    const loginRes = await h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`).set('Origin', 'https://evil.example').send({ email: 'loans@test.local', password: h.PW });
    expect(loginRes.status).toBe(403);
  });

  test('non-JSON bodies → 415; malformed JSON → 400', async () => {
    const a = h.makeApp(pool);
    const res = await h.request(a).post(`${h.ADMIN}/auth/login`).set('Content-Type', 'text/plain').send('email=x');
    expect(res.status).toBe(415);
    const bad = await h.request(a).post(`${h.ADMIN}/auth/login`).set('Content-Type', 'application/json').send('{"email":');
    expect(bad.status).toBe(400);
  });

  test('logout revokes the session; logout-all revokes every session', async () => {
    const s1 = await h.login(pool, 'loans@test.local');
    const out = await h.as(app, s1).post('/auth/logout');
    expect(out.status).toBe(200);
    expect(out.headers['set-cookie'][0]).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect((await h.as(app, s1).get('/auth/me')).status).toBe(401);
    const a = await h.login(pool, 'loans@test.local');
    const b = await h.login(pool, 'loans@test.local');
    expect((await h.as(app, a).post('/auth/logout-all')).status).toBe(200);
    expect((await h.as(app, a).get('/auth/me')).status).toBe(401);
    expect((await h.as(app, b).get('/auth/me')).status).toBe(401);
    expect((await h.auditRows(pool, 'auth.logout_all')).length).toBe(1);
  });

  test('idle timeout 30 min → 401 and the session is ended (not deleted)', async () => {
    const s = await h.login(pool, 'loans@test.local');
    await pool.query('UPDATE admin_sessions SET last_activity_at = NOW(3) - INTERVAL 31 MINUTE WHERE id = ?', [sha256(s.token)]);
    expect((await h.as(app, s).get('/auth/me')).status).toBe(401);
    const [[row]] = await pool.query('SELECT revoked_at FROM admin_sessions WHERE id = ?', [sha256(s.token)]);
    expect(row.revoked_at).not.toBeNull();
  });

  test('activity within 30 min keeps the session alive and refreshes at most once per minute', async () => {
    const s = await h.login(pool, 'loans@test.local');
    const id = sha256(s.token);
    await pool.query('UPDATE admin_sessions SET last_activity_at = NOW(3) - INTERVAL 29 MINUTE WHERE id = ?', [id]);
    expect((await h.as(app, s).get('/auth/me')).status).toBe(200);
    const [[r1]] = await pool.query('SELECT TIMESTAMPDIFF(SECOND, last_activity_at, NOW(3)) AS age FROM admin_sessions WHERE id = ?', [id]);
    expect(Number(r1.age)).toBeLessThan(5); // refreshed
    await pool.query('UPDATE admin_sessions SET last_activity_at = NOW(3) - INTERVAL 30 SECOND WHERE id = ?', [id]);
    expect((await h.as(app, s).get('/auth/me')).status).toBe(200);
    const [[r2]] = await pool.query('SELECT TIMESTAMPDIFF(SECOND, last_activity_at, NOW(3)) AS age FROM admin_sessions WHERE id = ?', [id]);
    expect(Number(r2.age)).toBeGreaterThanOrEqual(29); // throttled: not refreshed
  });

  test('absolute timeout 8 h → 401 even with recent activity', async () => {
    const s = await h.login(pool, 'loans@test.local');
    const [[r]] = await pool.query('SELECT TIMESTAMPDIFF(MINUTE, created_at, expires_at) AS mins FROM admin_sessions WHERE id = ?', [sha256(s.token)]);
    expect(Number(r.mins)).toBe(480);
    await pool.query('UPDATE admin_sessions SET expires_at = NOW(3) - INTERVAL 1 SECOND WHERE id = ?', [sha256(s.token)]);
    expect((await h.as(app, s).get('/auth/me')).status).toBe(401);
  });

  test('deactivated user is rejected on the next request', async () => {
    const tmp = await h.createUser(pool, { email: 'short-lived@test.local', name: 'Short Lived', role: 'viewer', businesses: ['loans'] });
    const s = await h.login(pool, 'short-lived@test.local');
    await pool.query('UPDATE admin_users SET is_active = FALSE WHERE public_id = ?', [tmp.id]);
    expect((await h.as(app, s).get('/auth/me')).status).toBe(401);
  });

  test('session cleanup sweeper ends idle and absolute-expired sessions, deletes nothing (AS15)', async () => {
    const idle = await h.login(pool, 'loans@test.local');
    const abs = await h.login(pool, 'loans@test.local');
    const live = await h.login(pool, 'loans@test.local');
    await pool.query('UPDATE admin_sessions SET last_activity_at = NOW(3) - INTERVAL 31 MINUTE WHERE id = ?', [sha256(idle.token)]);
    await pool.query('UPDATE admin_sessions SET expires_at = NOW(3) - INTERVAL 1 SECOND WHERE id = ?', [sha256(abs.token)]);
    const [[before]] = await pool.query('SELECT COUNT(*) AS n FROM admin_sessions');
    const logger = { info: jest.fn(), warn: jest.fn() };
    const sweeper = startSessionSweeper(pool, logger);
    await sweeper.tick();
    sweeper.stop();
    const [[after]] = await pool.query('SELECT COUNT(*) AS n FROM admin_sessions');
    expect(Number(after.n)).toBe(Number(before.n));
    const ended = async (s) => (await pool.query('SELECT revoked_at FROM admin_sessions WHERE id = ?', [sha256(s.token)]))[0][0].revoked_at;
    expect(await ended(idle)).not.toBeNull();
    expect(await ended(abs)).not.toBeNull();
    expect(await ended(live)).toBeNull();
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ ended: expect.any(Number) }), expect.any(String));
  });

  test('sweeper failures are logged, never thrown; concurrent ticks are skipped', async () => {
    const logger = { info: jest.fn(), warn: jest.fn() };
    let release;
    const slow = { query: jest.fn(() => new Promise((r) => (release = r))) };
    const sweeper = startSessionSweeper(slow, logger, { intervalMs: 60_000 });
    const first = sweeper.tick();
    await sweeper.tick(); // skipped while the first is running
    expect(slow.query).toHaveBeenCalledTimes(1);
    release([{ affectedRows: 0 }]);
    await first;
    const failing = startSessionSweeper({ query: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'ECONNRESET' })) }, logger);
    await failing.tick();
    failing.stop();
    sweeper.stop();
    expect(logger.warn).toHaveBeenCalledWith({ code: 'ECONNRESET' }, 'session sweeper failed');
  });
});

describe('temporary password (AS9)', () => {
  test('must change before using other APIs; policy enforced; other sessions revoked', async () => {
    const s = await h.login(pool, 'temp@test.local');
    expect(s.body.data.user.mustChangePassword).toBe(true);
    const blocked = await h.as(app, s).get('/enquiries');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await h.as(app, s).get('/auth/me')).status).toBe(200);

    const other = await h.login(pool, 'temp@test.local');
    const wrong = await h.as(app, s).post('/auth/change-password').send({ currentPassword: f.NOT_CURRENT, newPassword: f.NEW_PW });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('INVALID_CURRENT_PASSWORD');
    const weak = await h.as(app, s).post('/auth/change-password').send({ currentPassword: h.PW, newPassword: f.COMMON_PW });
    expect(weak.status).toBe(400);
    expect(weak.body.errors).toEqual([{ field: 'newPassword', message: 'Password is too common' }]);
    const same = await h.as(app, s).post('/auth/change-password').send({ currentPassword: h.PW, newPassword: h.PW });
    expect(same.status).toBe(400);
    const short = await h.as(app, s).post('/auth/change-password').send({ currentPassword: h.PW, newPassword: 'Short-1' });
    expect(short.status).toBe(400);

    const ok = await h.as(app, s).post('/auth/change-password').send({ currentPassword: h.PW, newPassword: f.NEW_PW });
    expect(ok.status).toBe(200);
    expect((await h.as(app, s).get('/enquiries')).status).toBe(200);
    expect((await h.as(app, other).get('/auth/me')).status).toBe(401);
    const [[u]] = await pool.query("SELECT password_changed_at, password_hash FROM admin_users WHERE email = 'temp@test.local'");
    expect(u.password_changed_at).not.toBeNull();
    expect(u.password_hash).toMatch(/^\$argon2id\$/);
    const audit = await h.auditRows(pool, 'auth.password_changed');
    expect(audit[0].changes).toEqual({ otherSessionsRevoked: 1 });
    expect(JSON.stringify(audit)).not.toContain(f.NEW_PW);
    await h.login(pool, 'temp@test.local', f.NEW_PW);
  });
});

describe('legacy endpoint', () => {
  test('GET /api/contact is 401 even with a valid admin session (AS10)', async () => {
    const s = await h.login(pool, 'super@test.local');
    const res = await h.request(app).get('/api/contact').set('Cookie', s.cookie);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, message: 'Authentication required' });
  });
});

describe('admin API rate limit (AS8)', () => {
  test('300 requests per 15 min per session, then 429', async () => {
    const fresh = h.makeApp(pool);
    const s = await h.login(pool, 'loans@test.local');
    for (let i = 0; i < 300; i++) {
      const res = await h.as(fresh, s).get('/auth/me');
      if (res.status !== 200) throw new Error(`request ${i + 1} returned ${res.status}`);
    }
    const res = await h.as(fresh, s).get('/auth/me');
    expect(res.status).toBe(429);
    expect(res.body.success).toBe(false);
    // A different session has its own budget.
    const s2 = await h.login(pool, 'loans@test.local');
    expect((await h.as(fresh, s2).get('/auth/me')).status).toBe(200);
  }, 60_000);
});
