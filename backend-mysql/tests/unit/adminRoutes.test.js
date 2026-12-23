'use strict';

// Route layer of the admin API, one router at a time: request validation, permission checks
// (403 before scope 404, §4.6.2), response shapes and status codes. Services are mocked and the
// database is a fake (tests/unit/support/fakeDb.js); no MySQL server is used.
const express = require('express');
const request = require('supertest');
const { errorHandler } = require('../../src/middlewares/errorHandler');
const { enquiriesRouter } = require('../../src/modules/enquiries/routes');
const { usersRouter } = require('../../src/modules/admin-users/routes');
const { loginRouter, sessionRouter, cookieOptions } = require('../../src/modules/auth/routes');
const { businessesRouter, duplicate } = require('../../src/modules/businesses/routes');
const { auditRouter } = require('../../src/modules/audit/routes');
const { adminRouter, noStore } = require('../../src/routes/admin');
const enquiryService = require('../../src/modules/enquiries/service');
const enquiryRepo = require('../../src/modules/enquiries/repository');
const userService = require('../../src/modules/admin-users/service');
const authService = require('../../src/modules/auth/service');
const sessions = require('../../src/modules/auth/sessions');
const { fakeDb, rows, ok, audits, silentLogger } = require('./support/fakeDb');
const { PW } = require('../fixtures');

const ID = '0b6a2d8e-3c1f-4d7a-9e2b-5f8c1a3d4e6f';
const ADMIN = { id: 3, publicId: 'u-3', email: 'a@example.com', name: 'Asha', role: 'admin', mustChangePassword: false };
const SCOPE = { all: false, businessIds: [4], businesses: [{ id: 4, slug: 'loans', name: 'Loans' }] };

/** Mounts one router behind a stand-in for requireAuth that sets the request context. */
function appWith(router, { permissions = [], scope = SCOPE, admin = ADMIN } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.id = 'req-1';
    req.admin = admin;
    req.permissions = new Set(permissions);
    req.scope = scope;
    req.session = { id: 'sess-1', csrf: 'csrf-1' };
    next();
  });
  app.use(router);
  app.use(errorHandler(silentLogger()));
  return app;
}

afterEach(() => jest.restoreAllMocks());

describe('enquiries routes', () => {
  const sms = { enabled: true, dispatchSoon: jest.fn() };
  const app = (permissions) => appWith(enquiriesRouter({ pool: {}, sms, logger: silentLogger() }), { permissions });
  const READ = ['enquiries.read'];

  test('list: validated filters with defaults reach the repository; meta has page, limit, total', async () => {
    const list = jest.spyOn(enquiryRepo, 'listEnquiries').mockResolvedValue({ total: 1, items: [{ id: 'e-1' }] });
    const res = await request(app(READ)).get('/enquiries?status=new&q=%20ravi%20');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: [{ id: 'e-1' }], meta: { page: 1, limit: 20, total: 1 } });
    expect(list.mock.calls[0][1]).toBe(SCOPE);
    expect(list.mock.calls[0][2]).toEqual({ page: 1, limit: 20, status: 'new', q: 'ravi', sort: 'createdAt:desc' });
  });

  test.each([
    ['an unknown status', 'status=done'],
    ['an unknown sort (no raw SQL in ORDER BY)', 'sort=created_at;DROP TABLE enquiries'],
    ['a limit above 100', 'limit=101'],
    ['a reversed date range (B10)', 'from=2026-12-10&to=2026-12-01'],
    ['an unknown parameter', 'admin=true'],
    ['a malformed assignee id', 'assignedTo=1 OR 1=1'],
  ])('list: %s → 400 before any database work', async (_l, qs) => {
    const list = jest.spyOn(enquiryRepo, 'listEnquiries');
    const res = await request(app(READ)).get(`/enquiries?${qs}`);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Validation failed');
    expect(list).not.toHaveBeenCalled();
  });

  test('list without enquiries.read → 403', async () => {
    expect((await request(app([])).get('/enquiries')).status).toBe(403);
  });

  test('get one: a non-UUID id → 400; a UUID reaches the service with the audit context', async () => {
    const get = jest.spyOn(enquiryService, 'getEnquiry').mockResolvedValue({ id: ID });
    expect((await request(app(READ)).get('/enquiries/123')).status).toBe(400);
    const res = await request(app(READ)).get(`/enquiries/${ID}`);
    expect(res.body).toEqual({ success: true, data: { id: ID } });
    expect(get.mock.calls[0][1]).toEqual({ ctx: { adminId: 3, ip: expect.any(String), requestId: 'req-1' }, scope: SCOPE, publicId: ID });
  });

  test('a service 404 (out of scope) passes through unchanged', async () => {
    const { AppError } = require('../../src/lib/errors');
    jest.spyOn(enquiryService, 'getEnquiry').mockRejectedValue(new AppError(404, 'NOT_FOUND', 'Enquiry not found'));
    const res = await request(app(READ)).get(`/enquiries/${ID}`);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, code: 'NOT_FOUND' });
  });

  test.each([
    ['status needs enquiries.update', { statusCode: 'closed' }, ['enquiries.classify'], 403],
    ['assignment needs enquiries.update', { assignedAdminId: null }, ['enquiries.classify'], 403],
    ['classification needs enquiries.classify', { businessSlug: 'loans' }, ['enquiries.update'], 403],
    ['both need both', { statusCode: 'closed', businessSlug: 'loans' }, ['enquiries.update'], 403],
    ['status with enquiries.update', { statusCode: 'closed' }, ['enquiries.update'], 200],
    ['both with both', { statusCode: 'closed', businessSlug: null }, ['enquiries.update', 'enquiries.classify'], 200],
  ])('patch: %s', async (_l, body, permissions, status) => {
    const update = jest.spyOn(enquiryService, 'updateEnquiry').mockResolvedValue({ id: ID });
    const res = await request(app(permissions)).patch(`/enquiries/${ID}`).send(body);
    expect(res.status).toBe(status);
    expect(update).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    if (status === 200) expect(update.mock.calls[0][1].changes).toEqual(body);
  });

  test.each([
    ['an empty body', {}],
    ['an unknown field (mass assignment)', { statusCode: 'closed', deletedAt: null }],
    ['an unknown status', { statusCode: 'archived' }],
  ])('patch: %s → 400', async (_l, body) => {
    expect((await request(app(['enquiries.update', 'enquiries.classify'])).patch(`/enquiries/${ID}`).send(body)).status).toBe(400);
  });

  test('delete needs enquiries.delete and answers success only', async () => {
    const del = jest.spyOn(enquiryService, 'softDelete').mockResolvedValue();
    expect((await request(app(READ)).delete(`/enquiries/${ID}`)).status).toBe(403);
    const res = await request(app(['enquiries.delete'])).delete(`/enquiries/${ID}`);
    expect(res.body).toEqual({ success: true });
    expect(del).toHaveBeenCalledTimes(1);
  });

  test('notes: list with read; add with update → 201, text trimmed; empty or 2001 characters → 400', async () => {
    jest.spyOn(enquiryService, 'listNotes').mockResolvedValue([]);
    const add = jest.spyOn(enquiryService, 'addNote').mockResolvedValue({ id: '1' });
    expect((await request(app(READ)).get(`/enquiries/${ID}/notes`)).body).toEqual({ success: true, data: [] });
    expect((await request(app(READ)).post(`/enquiries/${ID}/notes`).send({ note: 'x' })).status).toBe(403);
    const res = await request(app(['enquiries.update'])).post(`/enquiries/${ID}/notes`).send({ note: '  Called back  ' });
    expect(res.status).toBe(201);
    expect(add.mock.calls[0][1].note).toBe('Called back');
    expect((await request(app(['enquiries.update'])).post(`/enquiries/${ID}/notes`).send({ note: '   ' })).status).toBe(400);
    expect((await request(app(['enquiries.update'])).post(`/enquiries/${ID}/notes`).send({ note: 'x'.repeat(2001) })).status).toBe(400);
  });

  test('SMS retry: 202 pending, then the new outbox row is dispatched after the response', async () => {
    const retry = jest.spyOn(enquiryService, 'requestSmsRetry').mockResolvedValue({ smsId: 55 });
    sms.dispatchSoon.mockClear();
    const res = await request(app(['enquiries.update'])).post(`/enquiries/${ID}/sms/retry`).send({ acknowledgeDuplicateRisk: true });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ success: true, data: { status: 'pending' } });
    expect(retry.mock.calls[0][1]).toMatchObject({ acknowledgeDuplicateRisk: true, smsEnabled: true });
    expect(sms.dispatchSoon).toHaveBeenCalledWith(55);
  });

  test('SMS retry: a non-boolean acknowledgement → 400, nothing dispatched', async () => {
    sms.dispatchSoon.mockClear();
    const res = await request(app(['enquiries.update'])).post(`/enquiries/${ID}/sms/retry`).send({ acknowledgeDuplicateRisk: 'yes' });
    expect(res.status).toBe(400);
    expect(sms.dispatchSoon).not.toHaveBeenCalled();
  });

  test('export: needs enquiries.export; filters validated before the rate limit and the database', async () => {
    expect((await request(app(READ)).get('/enquiries/export')).status).toBe(403);
    expect((await request(app(['enquiries.export'])).get('/enquiries/export?page=2')).status).toBe(400);
  });
});

describe('users routes', () => {
  const MANAGE = ['users.manage'];
  const app = (permissions, opts = {}) => appWith(usersRouter({ pool: opts.pool || {} }), { permissions, ...opts });

  test('every user route needs users.manage', async () => {
    const a = app(['enquiries.read']);
    expect((await request(a).get('/users')).status).toBe(403);
    expect((await request(a).get(`/users/${ID}`)).status).toBe(403);
    expect((await request(a).delete(`/users/${ID}`)).status).toBe(403);
  });

  test('list and get', async () => {
    jest.spyOn(userService, 'listUsers').mockResolvedValue([{ id: 'u-1' }]);
    jest.spyOn(userService, 'getUser').mockResolvedValue({ id: ID });
    expect((await request(app(MANAGE)).get('/users')).body).toEqual({ success: true, data: [{ id: 'u-1' }] });
    expect((await request(app(MANAGE)).get(`/users/${ID}`)).body.data).toEqual({ id: ID });
  });

  test('create: e-mail normalised, businesses default to [], 201; the temporary password is passed, never returned', async () => {
    const create = jest.spyOn(userService, 'createUser').mockResolvedValue({ id: 'u-new' });
    const res = await request(app(MANAGE))
      .post('/users')
      .send({ email: '  New@Example.COM ', name: 'New', role: 'viewer', temporaryPassword: PW });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, data: { id: 'u-new' } });
    expect(create.mock.calls[0][1]).toMatchObject({ email: 'new@example.com', role: 'viewer', password: PW, businesses: [] });
  });

  test.each([
    ['an unknown role', { role: 'owner' }],
    ['a control character in the name', { name: 'A\u0007' }],
    ['an extra field', { isActive: true }],
    ['an invalid e-mail', { email: 'not-an-email' }],
  ])('create: %s → 400', async (_l, change) => {
    const body = { email: 'n@example.com', name: 'New', role: 'viewer', temporaryPassword: PW, ...change };
    expect((await request(app(MANAGE)).post('/users').send(body)).status).toBe(400);
  });

  test('patch passes the actor so self-changes can be refused; DELETE is a deactivation, never a hard delete', async () => {
    const update = jest.spyOn(userService, 'updateUser').mockResolvedValue({ id: ID });
    await request(app(MANAGE)).patch(`/users/${ID}`).send({ isActive: true });
    await request(app(MANAGE)).delete(`/users/${ID}`);
    expect(update.mock.calls.map((c) => [c[1].actorPublicId, c[1].changes])).toEqual([
      ['u-3', { isActive: true }],
      ['u-3', { isActive: false }],
    ]);
    expect((await request(app(MANAGE)).patch(`/users/${ID}`).send({})).status).toBe(400);
  });

  test('grants: slugs validated, then replaced', async () => {
    const set = jest.spyOn(userService, 'setGrants').mockResolvedValue({ id: ID });
    expect((await request(app(MANAGE)).put(`/users/${ID}/businesses`).send({ businesses: ['Not A Slug'] })).status).toBe(400);
    expect((await request(app(MANAGE)).put(`/users/${ID}/businesses`).send({ businesses: ['loans'] })).status).toBe(200);
    expect(set.mock.calls[0][1].businesses).toEqual(['loans']);
  });

  describe('assignees (AS14)', () => {
    const assignDb = () => fakeDb([[/FROM admin_users u JOIN roles r/, rows({ id: 1, public_id: 'u-1', full_name: 'Asha' })]]);

    test('needs enquiries.update', async () => {
      expect((await request(app(MANAGE)).get('/assignees?business=loans')).status).toBe(403);
    });

    test('a business in scope: id and name only', async () => {
      const pool = assignDb();
      const res = await request(app(['enquiries.update'], { pool })).get('/assignees?business=loans');
      expect(res.body).toEqual({ success: true, data: [{ id: 'u-1', name: 'Asha' }] });
      expect(pool.calls[0].params).toEqual([4]);
    });

    test('a business outside scope → empty list, no query (no existence leak)', async () => {
      const pool = assignDb();
      const res = await request(app(['enquiries.update'], { pool })).get('/assignees?business=insurance');
      expect(res.body).toEqual({ success: true, data: [] });
      expect(pool.calls).toHaveLength(0);
    });

    test('unassigned: empty for non-super callers, super_admins listed for super callers', async () => {
      const pool = assignDb();
      expect((await request(app(['enquiries.update'], { pool })).get('/assignees?business=unassigned')).body.data).toEqual([]);
      const res = await request(app(['enquiries.update'], { pool, scope: { all: true, businessIds: [], businesses: [] } })).get(
        '/assignees?business=unassigned',
      );
      expect(res.body.data).toEqual([{ id: 'u-1', name: 'Asha' }]);
      expect(pool.calls).toHaveLength(1);
    });

    test('missing business parameter → 400', async () => {
      expect((await request(app(['enquiries.update'])).get('/assignees')).status).toBe(400);
    });
  });
});

describe('auth routes', () => {
  const COOKIE = '__Host-fa_admin';
  const sessionRow = { admin_id: 3, public_id: 'u-3', email: 'a@example.com', full_name: 'Asha', role_code: 'admin', role_id: 2, password_changed_at: null };
  const accessDb = () =>
    fakeDb([
      ['FROM role_permissions', rows({ code: 'enquiries.read' })],
      ['FROM admin_business_access g', rows({ id: 4, slug: 'loans', name: 'Loans' })],
      ['UPDATE admin_sessions', ok(2)],
      ['INSERT INTO audit_logs', ok()],
    ]);

  test('cookie options: HttpOnly, SameSite=Strict, Secure for a __Host- cookie only', () => {
    expect(cookieOptions(COOKIE)).toEqual({ httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
    expect(cookieOptions('fa_admin').secure).toBe(false);
  });

  test('login: session cookie set, profile and CSRF token in the body, token never in the body', async () => {
    const pool = accessDb();
    jest.spyOn(authService, 'login').mockResolvedValue({ token: 'tok-123', csrfToken: 'csrf-9' });
    jest.spyOn(sessions, 'findSession').mockResolvedValue(sessionRow);
    const app = express();
    app.use(express.json());
    app.use(loginRouter({ pool, cookieName: COOKIE, loginLimiter: (req, res, next) => next() }));
    app.use(errorHandler(silentLogger()));
    const res = await request(app).post('/auth/login').set('User-Agent', 'jest-ua').send({ email: ' A@Example.com ', password: PW });
    expect(res.status).toBe(200);
    expect(authService.login.mock.calls[0][1]).toMatchObject({ email: 'a@example.com', password: PW, userAgent: 'jest-ua' });
    const cookie = res.headers['set-cookie'][0];
    expect(cookie).toMatch(/^__Host-fa_admin=tok-123;/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Max-Age=28800/);
    expect(res.body.data).toEqual({
      user: { id: 'u-3', email: 'a@example.com', name: 'Asha', role: 'admin', mustChangePassword: true },
      permissions: ['enquiries.read'],
      businesses: [{ slug: 'loans', name: 'Loans' }],
      csrfToken: 'csrf-9',
    });
    expect(JSON.stringify(res.body)).not.toContain('tok-123');
  });

  test('login: a malformed body → 400 without calling the service', async () => {
    const login = jest.spyOn(authService, 'login');
    const app = express();
    app.use(express.json());
    app.use(loginRouter({ pool: {}, cookieName: COOKIE, loginLimiter: (req, res, next) => next() }));
    app.use(errorHandler(silentLogger()));
    expect((await request(app).post('/auth/login').send({ email: 'x' })).status).toBe(400);
    expect((await request(app).post('/auth/login').send({ email: 'a@example.com', password: 'p', role: 'super_admin' })).status).toBe(400);
    expect(login).not.toHaveBeenCalled();
  });

  test('me: the profile from the request context', async () => {
    const res = await request(appWith(sessionRouter({ pool: {}, cookieName: COOKIE }), { permissions: ['audit.read'] })).get('/auth/me');
    expect(res.body.data).toEqual({ user: { id: 'u-3', email: 'a@example.com', name: 'Asha', role: 'admin', mustChangePassword: false }, permissions: ['audit.read'], businesses: [{ slug: 'loans', name: 'Loans' }], csrfToken: 'csrf-1' });
  });

  test('logout: this session revoked, audited, cookie cleared', async () => {
    const pool = accessDb();
    const res = await request(appWith(sessionRouter({ pool, cookieName: COOKIE }))).post('/auth/logout');
    expect(res.body).toEqual({ success: true });
    expect(pool.find('UPDATE admin_sessions')[0].params).toEqual(['sess-1']);
    expect(audits(pool)[0]).toMatchObject({ action: 'auth.logout', entityId: 'u-3' });
    expect(res.headers['set-cookie'][0]).toMatch(/^__Host-fa_admin=;.*Expires=Thu, 01 Jan 1970/);
  });

  test('logout-all: every session revoked and the count audited', async () => {
    const pool = accessDb();
    await request(appWith(sessionRouter({ pool, cookieName: COOKIE }))).post('/auth/logout-all');
    expect(pool.find('UPDATE admin_sessions')[0].params).toEqual([3, '']);
    expect(audits(pool)[0]).toMatchObject({ action: 'auth.logout_all', changes: { sessionsRevoked: 2 } });
  });

  test('change password: passes the current session so it is kept; extra fields → 400', async () => {
    const change = jest.spyOn(authService, 'changePassword').mockResolvedValue();
    const app = appWith(sessionRouter({ pool: {}, cookieName: COOKIE }));
    expect((await request(app).post('/auth/change-password').send({ currentPassword: 'a', newPassword: 'b' })).body).toEqual({ success: true });
    expect(change.mock.calls[0][1]).toMatchObject({ sessionId: 'sess-1', currentPassword: 'a', newPassword: 'b', admin: ADMIN });
    expect((await request(app).post('/auth/change-password').send({ currentPassword: 'a', newPassword: 'b', email: 'x' })).status).toBe(400);
  });
});

describe('businesses routes', () => {
  const MANAGE = ['businesses.manage'];
  const LOANS = { id: 4, slug: 'loans', name: 'Loans', is_active: 1, sort_order: 2 };
  const bizDb = (current = LOANS, extra = []) =>
    fakeDb([
      ...extra,
      ['WHERE id IN (?)', rows(LOANS)],
      ['FROM businesses WHERE slug = ?', current ? rows(current) : rows()],
      ['INSERT INTO businesses', ok()],
      ['UPDATE businesses SET', ok()],
      ['INSERT INTO audit_logs', ok()],
    ]);
  const app = (pool, permissions = MANAGE, scope = SCOPE) => appWith(businessesRouter({ pool }), { permissions, scope });

  test('list: only businesses in scope; an empty scope answers [] without a query', async () => {
    const pool = bizDb();
    const res = await request(app(pool, [])).get('/businesses');
    expect(res.body).toEqual({ success: true, data: [{ slug: 'loans', name: 'Loans', isActive: true, sortOrder: 2 }] });
    expect(pool.calls[0].params).toEqual([[4]]);
    const empty = bizDb();
    expect((await request(app(empty, [], { all: false, businessIds: [], businesses: [] })).get('/businesses')).body.data).toEqual([]);
    expect(empty.calls).toHaveLength(0);
  });

  test('create: needs businesses.manage; defaults applied; audited; 201', async () => {
    const pool = bizDb();
    expect((await request(app(pool, [])).post('/businesses').send({ slug: 'loans', name: 'Loans' })).status).toBe(403);
    const res = await request(app(pool)).post('/businesses').send({ slug: 'loans', name: ' Loans ' });
    expect(res.status).toBe(201);
    expect(pool.find('INSERT INTO businesses')[0].params).toEqual(['loans', 'Loans', 0, true]);
    expect(audits(pool)[0]).toMatchObject({ action: 'business.created', entityId: 'loans' });
  });

  test('create: a duplicate slug or name → 409 BUSINESS_EXISTS, rolled back', async () => {
    const pool = bizDb(LOANS, [['INSERT INTO businesses', Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' })]]);
    const res = await request(app(pool)).post('/businesses').send({ slug: 'loans', name: 'Loans' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('BUSINESS_EXISTS');
    expect(pool.events).toContain('rollback');
  });

  test('duplicate() maps only ER_DUP_ENTRY; other errors pass through', () => {
    const other = new Error('x');
    expect(duplicate(other)).toBe(other);
    expect(duplicate(null)).toBeNull();
  });

  test.each([
    ['an invalid slug', { slug: 'Bad Slug', name: 'x' }],
    ['a control character', { slug: 'ok', name: 'A\u0000' }],
    ['a negative sort order', { slug: 'ok', name: 'x', sortOrder: -1 }],
  ])('create: %s → 400', async (_l, body) => {
    expect((await request(app(bizDb())).post('/businesses').send(body)).status).toBe(400);
  });

  test('patch: only real changes are written and audited from → to', async () => {
    const pool = bizDb();
    const res = await request(app(pool)).patch('/businesses/loans').send({ name: 'Loans & Credit', sortOrder: 2, isActive: false });
    expect(res.status).toBe(200);
    const update = pool.find('UPDATE businesses SET')[0];
    expect(update.sql).toContain('SET name = ?, is_active = ? WHERE id = ?');
    expect(update.params).toEqual(['Loans & Credit', false, 4]);
    expect(audits(pool)[0].changes).toEqual({ name: { from: 'Loans', to: 'Loans & Credit' }, isActive: { from: true, to: false } });
    expect(pool.find('FROM businesses WHERE slug')[0].sql).toContain('FOR UPDATE');
  });

  test('patch: a new sort order alone', async () => {
    const pool = bizDb();
    await request(app(pool)).patch('/businesses/loans').send({ sortOrder: 9 });
    expect(audits(pool)[0].changes).toEqual({ sortOrder: { from: 2, to: 9 } });
  });

  test('patch: no change → nothing written; unknown business → 404; renaming onto an existing name → 409', async () => {
    const same = bizDb();
    await request(app(same)).patch('/businesses/loans').send({ name: 'Loans', isActive: true });
    expect(same.find('UPDATE businesses')).toHaveLength(0);
    expect(audits(same)).toHaveLength(0);

    expect((await request(app(bizDb(null))).patch('/businesses/nope').send({ name: 'x' })).status).toBe(404);

    const dup = bizDb(LOANS, [['UPDATE businesses SET', Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' })]]);
    expect((await request(app(dup)).patch('/businesses/loans').send({ name: 'Insurance' })).status).toBe(409);
  });

  test('patch: an empty body → 400', async () => {
    expect((await request(app(bizDb())).patch('/businesses/loans').send({})).status).toBe(400);
  });
});

describe('audit log route', () => {
  const auditDb = () =>
    fakeDb([
      ['SELECT COUNT(*) AS total FROM audit_logs', rows({ total: '1' })],
      [/FROM audit_logs a LEFT JOIN admin_users/, rows({ id: 5, action: 'auth.logout', entity_type: 'admin_user', entity_id: 'u-3', changes: null, request_id: 'r', created_at: 't', admin_public_id: 'u-3', admin_name: 'Asha' }, { id: 6, action: 'auth.login_failed', entity_type: 'admin_user', entity_id: null, changes: { reason: 'unknown_account' }, request_id: 'r2', created_at: 't2', admin_public_id: null, admin_name: null })],
    ]);

  test('needs audit.read', async () => {
    expect((await request(appWith(auditRouter({ pool: auditDb() }))).get('/audit-logs')).status).toBe(403);
  });

  test('filters become parameters; a system row has no admin', async () => {
    const pool = auditDb();
    const res = await request(appWith(auditRouter({ pool }), { permissions: ['audit.read'] })).get(
      '/audit-logs?action=auth.logout&entityType=admin_user&entityId=u-3&from=2026-12-01&to=2026-12-02&page=2&limit=10',
    );
    expect(res.status).toBe(200);
    expect(res.body.meta).toEqual({ page: 2, limit: 10, total: 1 });
    expect(res.body.data.map((r) => [r.id, r.admin])).toEqual([
      ['5', { id: 'u-3', name: 'Asha' }],
      ['6', null],
    ]);
    const [count, page] = pool.calls;
    expect(count.params.slice(0, 3)).toEqual(['auth.logout', 'admin_user', 'u-3']);
    expect(count.params[3]).toBeInstanceOf(Date);
    expect(page.params.slice(-2)).toEqual([10, 10]);
  });

  test('no filters: no WHERE clause', async () => {
    const pool = auditDb();
    await request(appWith(auditRouter({ pool }), { permissions: ['audit.read'] })).get('/audit-logs');
    expect(pool.calls[0].sql).not.toContain('WHERE');
  });

  test.each([['action=DROP'], ['entityType=Admin-User'], ['from=2026-12-05&to=2026-12-01'], ['limit=0']])('invalid query %s → 400', async (qs) => {
    expect((await request(appWith(auditRouter({ pool: auditDb() }), { permissions: ['audit.read'] })).get(`/audit-logs?${qs}`)).status).toBe(400);
  });
});

describe('admin router composition (order of the gates)', () => {
  const env = { SESSION_COOKIE_NAME: 'fa_admin', CORS_ADMIN_ORIGINS: ['https://admin.example.com'] };
  const app = (pool = fakeDb([['FROM admin_sessions s', rows()]])) => {
    const a = express();
    a.use((req, res, next) => ((req.id = 'req-1'), next()));
    a.use('/api/v1/admin', adminRouter({ env, pool, logger: silentLogger(), sms: { enabled: false } }));
    a.use(errorHandler(silentLogger()));
    return a;
  };

  test('every admin response is marked no-store', async () => {
    const res = await request(app()).get('/api/v1/admin/enquiries');
    expect(res.status).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers.pragma).toBe('no-cache');
  });

  test('a cross-site Origin is refused before authentication', async () => {
    const pool = fakeDb([]);
    const res = await request(app(pool)).get('/api/v1/admin/enquiries').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(pool.calls).toHaveLength(0);
  });

  test('a form-encoded body is refused (415) before authentication', async () => {
    const res = await request(app()).post('/api/v1/admin/auth/login').type('form').send('email=a&password=b');
    expect(res.status).toBe(415);
  });

  test('login is reachable without a session (validation answers first)', async () => {
    const res = await request(app()).post('/api/v1/admin/auth/login').send({});
    expect(res.status).toBe(400);
  });

  test('unknown admin paths are 401 without a session (deny by default), never a route listing', async () => {
    const res = await request(app()).get('/api/v1/admin/does-not-exist');
    expect(res.status).toBe(401);
  });

  test('with a valid session: unknown path → JSON 404; a write without the CSRF token → 403', async () => {
    const token = sessions.newToken();
    const pool = fakeDb([
      ['FROM admin_sessions s', rows({ id: 'h', data: { csrf: 'c' }, absolute_expired: '0', idle_expired: '0', needs_touch: '0', admin_id: 3, public_id: 'u-3', email: 'a@example.com', full_name: 'Asha', role_id: 2, is_active: '1', password_changed_at: 't', role_code: 'admin' })],
      ['FROM role_permissions', rows()],
      ['FROM admin_business_access g', rows()],
    ]);
    const a = app(pool);
    const notFound = await request(a).get('/api/v1/admin/does-not-exist').set('Cookie', `fa_admin=${token}`);
    expect(notFound.status).toBe(404);
    expect(notFound.body).toEqual({ success: false, message: 'Not found', requestId: 'req-1' });
    const noCsrf = await request(a).post('/api/v1/admin/auth/logout').set('Cookie', `fa_admin=${token}`);
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.code).toBe('CSRF_INVALID');
  });

  test('noStore sets both headers and continues', () => {
    const res = { set: jest.fn() };
    const next = jest.fn();
    noStore()({}, res, next);
    expect(res.set.mock.calls).toEqual([
      ['Cache-Control', 'no-store'],
      ['Pragma', 'no-cache'],
    ]);
    expect(next).toHaveBeenCalled();
  });
});
