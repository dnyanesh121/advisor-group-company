'use strict';

// Login, lockout and password change (design §4.7, AS8, AS9, A4) with a mocked database.
const password = require('../../src/lib/password');
const { login, changePassword } = require('../../src/modules/auth/service');
const sessions = require('../../src/modules/auth/sessions');
const { loadPermissions, loadScope } = require('../../src/modules/auth/access');
const { SECURITY } = require('../../src/config/security');
const { fakeDb, rows, ok, audits } = require('./support/fakeDb');
const { PW, WRONG_PW, NEW_PW } = require('../fixtures');

const LOCK_S = SECURITY.lockout.durationMs / 1000;
const USER = { id: 7, public_id: 'u-7', email: 'staff@example.com', password_hash: 'stored-hash', is_active: '1', locked: '0' };
const CREDS = { email: USER.email, password: PW, ip: '203.0.113.9', userAgent: 'jest', requestId: 'req-1' };

/**
 * Database for one login: sourceCounts are the per-source failure counts returned by successive
 * per-source checks (the first is the pre-check, the second the post-failure check).
 */
function loginDb({ user = USER, sourceCounts = [0, 0], failedCount = 0 } = {}) {
  const counts = [...sourceCounts];
  return fakeDb([
    [/COUNT\(\*\) AS n FROM login_attempts/, () => rows({ n: String(counts.length > 1 ? counts.shift() : counts[0]) })],
    ['FROM admin_users WHERE email = ?', user ? rows(user) : rows()],
    ['SELECT failed_login_count', rows({ failed_login_count: failedCount })],
    ['UPDATE admin_users SET', ok()],
    ['INSERT INTO login_attempts', ok()],
    ['INSERT INTO admin_sessions', ok()],
    ['INSERT INTO audit_logs', ok()],
  ]);
}

const attempts = (db) => db.find('INSERT INTO login_attempts').map((c) => ({ email: c.params[0], ip: c.params[1], succeeded: c.params[2] }));

let verify;
let dummy;
beforeEach(() => {
  verify = jest.spyOn(password, 'verifyPassword').mockImplementation(async (hash, plain) => plain === PW);
  dummy = jest.spyOn(password, 'verifyDummy').mockResolvedValue(false);
  jest.spyOn(password, 'needsRehash').mockReturnValue(false);
  jest.spyOn(password, 'hashPassword').mockImplementation(async (plain) => `hash(${plain.length})`);
});
afterEach(() => jest.restoreAllMocks());

const INVALID = { status: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' };

describe('login: every failure looks the same to the caller', () => {
  test('unknown account: dummy hash work, failed attempt and audit recorded, no session', async () => {
    const db = loginDb({ user: null });
    await expect(login(db, CREDS)).rejects.toMatchObject(INVALID);
    expect(dummy).toHaveBeenCalledWith(PW);
    expect(verify).not.toHaveBeenCalled();
    expect(attempts(db)).toEqual([{ email: USER.email, ip: CREDS.ip, succeeded: false }]);
    expect(audits(db)).toEqual([
      { adminId: null, action: 'auth.login_failed', entityType: 'admin_user', entityId: null, changes: { reason: 'unknown_account' } },
    ]);
    expect(db.find('admin_sessions')).toHaveLength(0);
  });

  test('inactive account: same 401; the audit keeps the real reason', async () => {
    const db = loginDb({ user: { ...USER, is_active: '0' } });
    await expect(login(db, CREDS)).rejects.toMatchObject(INVALID);
    expect(verify).not.toHaveBeenCalled();
    expect(audits(db)[0]).toMatchObject({ adminId: 7, entityId: 'u-7', changes: { reason: 'inactive' } });
  });

  test('"0" from MySQL BIGINT is treated as inactive, not truthy', async () => {
    const db = loginDb({ user: { ...USER, is_active: 0 } });
    await expect(login(db, CREDS)).rejects.toMatchObject(INVALID);
  });

  test('source locked (5 failures from this address): the correct password is not even checked', async () => {
    const db = loginDb({ sourceCounts: [SECURITY.lockout.failedAttempts] });
    await expect(login(db, CREDS)).rejects.toMatchObject(INVALID);
    expect(verify).not.toHaveBeenCalled();
    expect(dummy).toHaveBeenCalledTimes(1);
    expect(audits(db)[0].changes).toEqual({ reason: 'source_locked' });
    // Not counted toward the account-wide lock.
    expect(db.find('SELECT failed_login_count')).toHaveLength(0);
  });

  test('the per-source check is made with the email and address, and the lock window in seconds', async () => {
    const db = loginDb({ sourceCounts: [SECURITY.lockout.failedAttempts - 1] });
    await login(db, CREDS);
    const check = db.find('COUNT(*) AS n FROM login_attempts')[0];
    expect(check.params).toEqual([USER.email, CREDS.ip, LOCK_S, USER.email, CREDS.ip]);
  });

  test('account-wide lock in force: same 401, password not checked', async () => {
    const db = loginDb({ user: { ...USER, locked: '1' } });
    await expect(login(db, CREDS)).rejects.toMatchObject(INVALID);
    expect(verify).not.toHaveBeenCalled();
    expect(audits(db)[0].changes).toEqual({ reason: 'locked' });
  });
});

describe('login: wrong password', () => {
  test('below both thresholds: counter incremented in one transaction, no lock', async () => {
    const db = loginDb({ failedCount: 3, sourceCounts: [0, 1] });
    await expect(login(db, { ...CREDS, password: WRONG_PW })).rejects.toMatchObject(INVALID);
    const update = db.find('UPDATE admin_users SET failed_login_count')[0];
    expect(update.sql).toContain('locked_until = locked_until');
    expect(update.params).toEqual([4, USER.id]);
    expect(db.events).toEqual(['begin', 'commit', 'release']);
    expect(audits(db).map((a) => a.action)).toEqual(['auth.login_failed']);
    expect(audits(db)[0].changes).toEqual({ reason: 'wrong_password' });
    expect(attempts(db)).toEqual([{ email: USER.email, ip: CREDS.ip, succeeded: false }]);
  });

  test('the 20th consecutive failure locks the account everywhere for 15 minutes and resets the counter', async () => {
    const db = loginDb({ failedCount: SECURITY.lockout.accountFailedAttempts - 1 });
    await expect(login(db, { ...CREDS, password: WRONG_PW })).rejects.toMatchObject(INVALID);
    const update = db.find('UPDATE admin_users SET failed_login_count')[0];
    expect(update.sql).toContain('NOW(3) + INTERVAL ? SECOND');
    expect(update.params).toEqual([0, LOCK_S, USER.id]);
    expect(audits(db).map((a) => [a.action, a.changes])).toEqual([
      ['auth.login_failed', { reason: 'wrong_password' }],
      ['auth.locked', { scope: 'account', durationMinutes: 15 }],
    ]);
  });

  test('the 5th failure from one address records a source lock (audited once)', async () => {
    const db = loginDb({ failedCount: 0, sourceCounts: [SECURITY.lockout.failedAttempts - 1, SECURITY.lockout.failedAttempts] });
    await expect(login(db, { ...CREDS, password: WRONG_PW })).rejects.toMatchObject(INVALID);
    expect(audits(db).map((a) => [a.action, a.changes])).toEqual([
      ['auth.login_failed', { reason: 'wrong_password' }],
      ['auth.locked', { scope: 'source', durationMinutes: 15 }],
    ]);
  });

  test('a database error while recording the failure rolls the transaction back and is not hidden as 401', async () => {
    const db = loginDb();
    db.prepend(['SELECT failed_login_count', new Error('lost connection')]);
    await expect(login(db, { ...CREDS, password: WRONG_PW })).rejects.toThrow('lost connection');
    expect(db.events).toEqual(['begin', 'rollback', 'release']);
  });
});

describe('login: success', () => {
  test('counters reset, session created with a hashed token, attempt and audit recorded', async () => {
    const db = loginDb();
    const result = await login(db, { ...CREDS, userAgent: 'x'.repeat(300) });
    expect(result).toEqual({ token: expect.any(String), csrfToken: expect.any(String) });
    expect(result.token).not.toBe(result.csrfToken);

    const reset = db.find('UPDATE admin_users SET failed_login_count = 0')[0];
    expect(reset.sql).not.toContain('password_hash');
    expect(reset.params).toEqual([USER.id]);

    const insert = db.find('INSERT INTO admin_sessions')[0];
    expect(insert.params[0]).toBe(sessions.hashToken(result.token)); // only the hash is stored
    expect(insert.params[0]).not.toBe(result.token);
    expect(JSON.parse(insert.params[2])).toEqual({ csrf: result.csrfToken });
    expect(insert.params[4]).toHaveLength(255); // user agent truncated to the column size
    expect(insert.params[5]).toBe(sessions.ABSOLUTE_S);

    expect(attempts(db)).toEqual([{ email: USER.email, ip: CREDS.ip, succeeded: true }]);
    expect(audits(db).map((a) => a.action)).toEqual(['auth.login_success']);
    expect(db.events).toEqual(['begin', 'commit', 'release']);
  });

  test('an outdated hash is upgraded in the same update', async () => {
    password.needsRehash.mockReturnValue(true);
    const db = loginDb();
    await login(db, CREDS);
    const reset = db.find('UPDATE admin_users SET failed_login_count = 0')[0];
    expect(reset.sql).toContain('password_hash = ?');
    expect(reset.params).toEqual([`hash(${PW.length})`, USER.id]);
  });

  test('a missing user agent is stored as NULL', async () => {
    const db = loginDb();
    await login(db, { ...CREDS, userAgent: undefined });
    expect(db.find('INSERT INTO admin_sessions')[0].params[4]).toBeNull();
  });
});

describe('changePassword (AS9)', () => {
  const admin = { id: 7, publicId: 'u-7', email: USER.email };
  const pwDb = () =>
    fakeDb([
      ['SELECT password_hash FROM admin_users', rows({ password_hash: 'stored-hash' })],
      ['UPDATE admin_users SET password_hash', ok()],
      ['UPDATE admin_sessions SET revoked_at', ok(2)],
      ['INSERT INTO audit_logs', ok()],
    ]);

  test('wrong current password → 400, nothing written', async () => {
    const db = pwDb();
    await expect(changePassword(db, { admin, sessionId: 's1', currentPassword: WRONG_PW, newPassword: NEW_PW })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_CURRENT_PASSWORD',
    });
    expect(db.find(/^\s*UPDATE /)).toHaveLength(0);
  });

  test('the new password must differ from the current one', async () => {
    const db = pwDb();
    const err = await changePassword(db, { admin, sessionId: 's1', currentPassword: PW, newPassword: PW }).catch((e) => e);
    expect(err).toMatchObject({ status: 400, code: 'PASSWORD_POLICY' });
    expect(err.errors).toContainEqual({ field: 'newPassword', message: 'New password must differ from the current password' });
    expect(db.find(/^\s*UPDATE /)).toHaveLength(0);
  });

  test('policy problems are returned per field (too short)', async () => {
    const err = await changePassword(pwDb(), { admin, sessionId: 's1', currentPassword: PW, newPassword: 'short' }).catch((e) => e);
    expect(err.code).toBe('PASSWORD_POLICY');
    expect(err.errors.length).toBeGreaterThan(0);
    expect(err.errors.every((e) => e.field === 'newPassword')).toBe(true);
  });

  test('success: new hash stored, every OTHER session revoked, audited with the count only', async () => {
    const db = pwDb();
    await changePassword(db, { admin, sessionId: 'keep-me', currentPassword: PW, newPassword: NEW_PW, ip: '::1', requestId: 'r' });
    expect(db.find('UPDATE admin_users SET password_hash')[0].params).toEqual([`hash(${NEW_PW.length})`, 7]);
    expect(db.find('UPDATE admin_sessions')[0].params).toEqual([7, 'keep-me']);
    expect(audits(db)).toEqual([
      { adminId: 7, action: 'auth.password_changed', entityType: 'admin_user', entityId: 'u-7', changes: { otherSessionsRevoked: 2 } },
    ]);
    expect(JSON.stringify(db.calls)).not.toContain(NEW_PW); // the plain password never reaches SQL
  });
});

describe('session store (design §5.3, AS15)', () => {
  test('tokens are 256-bit base64url; only a SHA-256 hex hash is stored', () => {
    const t = sessions.newToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessions.newToken()).not.toBe(t);
    expect(sessions.hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(sessions.hashToken(t)).toBe(sessions.hashToken(t));
  });

  test.each([[undefined], [123], ['short'], ['x'.repeat(101)]])('findSession(%p) is refused without touching the database', async (token) => {
    const db = fakeDb([]);
    await expect(sessions.findSession(db, token)).resolves.toBeNull();
    expect(db.calls).toHaveLength(0);
  });

  test('findSession looks up the hash with the idle and refresh windows; unknown → null', async () => {
    const db = fakeDb([['FROM admin_sessions s', rows()]]);
    const token = sessions.newToken();
    await expect(sessions.findSession(db, token)).resolves.toBeNull();
    expect(db.calls[0].params).toEqual([1800, 60, sessions.hashToken(token)]);
    expect(db.calls[0].sql).toContain('s.revoked_at IS NULL');
  });

  test('findSession returns the joined row', async () => {
    const db = fakeDb([['FROM admin_sessions s', rows({ id: 'h', admin_id: 1 })]]);
    await expect(sessions.findSession(db, sessions.newToken())).resolves.toEqual({ id: 'h', admin_id: 1 });
  });

  test('touch and revoke never resurrect a revoked session', async () => {
    const db = fakeDb([['UPDATE admin_sessions', ok()]]);
    await sessions.touchSession(db, 'h1');
    await sessions.revokeSession(db, 'h2');
    expect(db.calls.map((c) => [c.sql.includes('revoked_at IS NULL'), c.params])).toEqual([
      [true, ['h1']],
      [true, ['h2']],
    ]);
  });

  test('revokeAllForAdmin: without an exception every session is revoked; returns the count', async () => {
    const db = fakeDb([['UPDATE admin_sessions', ok(3)]]);
    await expect(sessions.revokeAllForAdmin(db, 9)).resolves.toBe(3);
    expect(db.calls[0].params).toEqual([9, '']);
  });

  test('endExpiredSessions marks idle or absolute-expired sessions ended and never deletes', async () => {
    const db = fakeDb([['UPDATE admin_sessions SET revoked_at', ok(4)]]);
    await expect(sessions.endExpiredSessions(db)).resolves.toBe(4);
    expect(db.calls[0].params).toEqual([1800]);
    expect(db.calls[0].sql).not.toMatch(/DELETE/i);
  });
});

describe('permissions and company scope (design §4.6.1, C3)', () => {
  test('permissions are the role codes in id order', async () => {
    const db = fakeDb([['FROM role_permissions', rows({ code: 'enquiries.read' }, { code: 'enquiries.update' })]]);
    await expect(loadPermissions(db, 2)).resolves.toEqual(['enquiries.read', 'enquiries.update']);
    expect(db.calls[0].params).toEqual([2]);
  });

  test('super_admin: every business, flagged all', async () => {
    const list = [{ id: 1, slug: 'a', name: 'A' }, { id: 2, slug: 'b', name: 'B' }];
    const db = fakeDb([['SELECT id, slug, name FROM businesses', rows(...list)]]);
    await expect(loadScope(db, { adminId: 1, roleCode: 'super_admin' })).resolves.toEqual({ all: true, businessIds: [1, 2], businesses: list });
  });

  test('other roles: only granted businesses, never all', async () => {
    const db = fakeDb([['FROM admin_business_access g', rows({ id: 2, slug: 'b', name: 'B' })]]);
    await expect(loadScope(db, { adminId: 5, roleCode: 'admin' })).resolves.toEqual({
      all: false,
      businessIds: [2],
      businesses: [{ id: 2, slug: 'b', name: 'B' }],
    });
    expect(db.calls[0].params).toEqual([5]);
  });

  test('a user with no grants has an empty scope', async () => {
    const db = fakeDb([['FROM admin_business_access g', rows()]]);
    await expect(loadScope(db, { adminId: 5, roleCode: 'viewer' })).resolves.toMatchObject({ all: false, businessIds: [] });
  });
});
