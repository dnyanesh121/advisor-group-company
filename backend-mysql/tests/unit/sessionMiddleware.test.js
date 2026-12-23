'use strict';

// Admin API gates (design §5.3, AS9, AS15): authentication, temporary-password gate, CSRF,
// Origin allowlist, JSON-only bodies and permissions. Database mocked.
const {
  requireAuth,
  requirePasswordCurrent,
  csrf,
  originCheck,
  jsonOnly,
  requirePermission,
} = require('../../src/middlewares/session');
const sessions = require('../../src/modules/auth/sessions');
const { fakeDb, rows, ok } = require('./support/fakeDb');

const COOKIE = 'fa_admin';

function mockReq({ method = 'GET', path = '/', headers = {}, ...rest } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method,
    path,
    id: 'req-1',
    headers: lower,
    get: (name) => lower[name.toLowerCase()],
    is: (type) => (lower['content-type'] || '').split(';')[0].trim() === type,
    ...rest,
  };
}
function mockRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = jest.fn((c) => ((res.statusCode = c), res));
  res.json = jest.fn((b) => ((res.body = b), res));
  return res;
}

const SESSION_ROW = {
  id: 'hash-1',
  data: { csrf: 'csrf-1' },
  absolute_expired: '0',
  idle_expired: '0',
  needs_touch: '0',
  admin_id: 3,
  public_id: 'u-3',
  email: 'a@example.com',
  full_name: 'Asha',
  role_id: 2,
  is_active: '1',
  password_changed_at: new Date('2026-12-01'),
  role_code: 'admin',
};

function authDb(row = SESSION_ROW) {
  return fakeDb([
    ['FROM admin_sessions s', row ? rows(row) : rows()],
    ['UPDATE admin_sessions SET last_activity_at', ok()],
    ['UPDATE admin_sessions SET revoked_at', ok()],
    ['FROM role_permissions', rows({ code: 'enquiries.read' })],
    ['FROM admin_business_access g', rows({ id: 4, slug: 'loans', name: 'Loans' })],
  ]);
}

async function runAuth(db, cookie) {
  const req = mockReq({ headers: cookie === undefined ? {} : { cookie } });
  const res = mockRes();
  const next = jest.fn();
  await requireAuth({ pool: db, cookieName: COOKIE })(req, res, next);
  return { req, res, next };
}

const token = sessions.newToken();

describe('requireAuth: deny by default', () => {
  test('no cookie → 401 without a database query', async () => {
    const db = authDb();
    const { res, next } = await runAuth(db);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ success: false, message: 'Authentication required', requestId: 'req-1' });
    expect(next).not.toHaveBeenCalled();
    expect(db.calls).toHaveLength(0);
  });

  test('a cookie with another name is ignored', async () => {
    const { res } = await runAuth(authDb(), `other=${token}`);
    expect(res.statusCode).toBe(401);
  });

  test('unknown or revoked session → 401', async () => {
    const { res, next } = await runAuth(authDb(null), `${COOKIE}=${token}`);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  test.each([
    ['absolute timeout (8 h)', { absolute_expired: '1' }],
    ['idle timeout (30 min)', { idle_expired: '1' }],
    ['deactivated user', { is_active: '0' }],
  ])('%s → session ended (not deleted) and 401', async (_label, change) => {
    const db = authDb({ ...SESSION_ROW, ...change });
    const { res, next } = await runAuth(db, `${COOKIE}=${token}`);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(db.find('UPDATE admin_sessions SET revoked_at').map((c) => c.params)).toEqual([['hash-1']]);
    expect(db.find(/DELETE/)).toHaveLength(0);
    expect(db.find('role_permissions')).toHaveLength(0);
  });

  test('valid session: request context built from the database; activity not refreshed within a minute', async () => {
    const db = authDb();
    const { req, next, res } = await runAuth(db, `x=1; ${COOKIE}=${token}`);
    expect(next).toHaveBeenCalledWith();
    expect(res.status).not.toHaveBeenCalled();
    expect(req.session).toEqual({ id: 'hash-1', csrf: 'csrf-1' });
    expect(req.admin).toEqual({ id: 3, publicId: 'u-3', email: 'a@example.com', name: 'Asha', roleId: 2, role: 'admin', mustChangePassword: false });
    expect([...req.permissions]).toEqual(['enquiries.read']);
    expect(req.scope).toEqual({ all: false, businessIds: [4], businesses: [{ id: 4, slug: 'loans', name: 'Loans' }] });
    expect(db.find('last_activity_at = NOW')).toHaveLength(0);
  });

  test('activity older than a minute is refreshed (idle-refresh throttle)', async () => {
    const db = authDb({ ...SESSION_ROW, needs_touch: '1' });
    const { next } = await runAuth(db, `${COOKIE}=${token}`);
    expect(next).toHaveBeenCalled();
    expect(db.find('UPDATE admin_sessions SET last_activity_at').map((c) => c.params)).toEqual([['hash-1']]);
  });

  test('a temporary password (never changed) is flagged', async () => {
    const { req } = await runAuth(authDb({ ...SESSION_ROW, password_changed_at: null }), `${COOKIE}=${token}`);
    expect(req.admin.mustChangePassword).toBe(true);
  });
});

describe('requirePasswordCurrent (AS9)', () => {
  const gate = requirePasswordCurrent();
  const run = (method, path, mustChangePassword) => {
    const req = mockReq({ method, path, admin: { mustChangePassword } });
    const res = mockRes();
    const next = jest.fn();
    gate(req, res, next);
    return { res, next };
  };

  test('a current password passes everywhere', () => {
    expect(run('DELETE', '/users/x', false).next).toHaveBeenCalled();
  });

  test.each([
    ['GET', '/auth/me'],
    ['POST', '/auth/change-password'],
    ['POST', '/auth/logout'],
  ])('temporary password: %s %s is allowed', (method, path) => {
    expect(run(method, path, true).next).toHaveBeenCalled();
  });

  test.each([
    ['GET', '/enquiries'],
    ['POST', '/auth/logout-all'],
    ['GET', '/auth/change-password'],
  ])('temporary password: %s %s → 403 PASSWORD_CHANGE_REQUIRED', (method, path) => {
    const { res, next } = run(method, path, true);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });
});

describe('csrf (synchronizer token)', () => {
  const run = (method, sent) => {
    const req = mockReq({ method, headers: sent === undefined ? {} : { 'X-CSRF-Token': sent }, session: { csrf: 'right-token' } });
    const res = mockRes();
    const next = jest.fn();
    csrf()(req, res, next);
    return { res, next };
  };

  test.each(['GET', 'HEAD', 'OPTIONS'])('%s needs no token', (m) => {
    expect(run(m).next).toHaveBeenCalled();
  });

  test('matching token passes', () => {
    expect(run('POST', 'right-token').next).toHaveBeenCalled();
  });

  test.each([
    ['missing', undefined],
    ['empty', ''],
    ['wrong', 'wrong-token'],
    ['prefix of the right one', 'right-tok'],
  ])('%s token on a write → 403 CSRF_INVALID', (_l, sent) => {
    const { res, next } = run('PATCH', sent);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });
});

describe('originCheck (admin API)', () => {
  const run = (allowed, origin) => {
    const req = mockReq({ headers: origin ? { origin } : {} });
    const res = mockRes();
    const next = jest.fn();
    originCheck(allowed)(req, res, next);
    return { res, next };
  };

  test('no Origin header (server-side client) is allowed', () => {
    expect(run([], undefined).next).toHaveBeenCalled();
  });
  test('an allowlisted origin is allowed', () => {
    expect(run(['https://admin.example.com'], 'https://admin.example.com').next).toHaveBeenCalled();
  });
  test.each(['https://evil.example', 'https://admin.example.com.evil.example', 'null'])('%s → 403', (origin) => {
    const { res, next } = run(['https://admin.example.com'], origin);
    expect(next).not.toHaveBeenCalled();
    expect(res.body.code).toBe('ORIGIN_NOT_ALLOWED');
  });
  test('an empty allowlist refuses every browser origin', () => {
    expect(run([], 'https://admin.example.com').res.statusCode).toBe(403);
  });
});

describe('jsonOnly', () => {
  const run = (headers) => {
    const req = mockReq({ method: 'POST', headers });
    const res = mockRes();
    const next = jest.fn();
    jsonOnly()(req, res, next);
    return { res, next };
  };

  test('no body: any content type passes', () => {
    expect(run({}).next).toHaveBeenCalled();
    expect(run({ 'content-length': '0', 'content-type': 'text/plain' }).next).toHaveBeenCalled();
  });
  test('JSON body passes', () => {
    expect(run({ 'content-length': '2', 'content-type': 'application/json; charset=utf-8' }).next).toHaveBeenCalled();
  });
  test.each([
    [{ 'content-length': '5', 'content-type': 'text/plain' }],
    [{ 'content-length': '5', 'content-type': 'application/x-www-form-urlencoded' }],
    [{ 'transfer-encoding': 'chunked', 'content-type': 'multipart/form-data' }],
    [{ 'content-length': '5' }],
  ])('a non-JSON body (simple cross-site request) → 415: %p', (headers) => {
    const { res, next } = run(headers);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(415);
  });
});

describe('requirePermission', () => {
  const run = (have, ...need) => {
    const req = mockReq({ permissions: new Set(have) });
    const res = mockRes();
    const next = jest.fn();
    requirePermission(...need)(req, res, next);
    return { res, next };
  };
  test('all required codes present → next', () => {
    expect(run(['a', 'b', 'c'], 'a', 'b').next).toHaveBeenCalled();
  });
  test('any code missing → 403 FORBIDDEN', () => {
    const { res, next } = run(['a'], 'a', 'b');
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});
