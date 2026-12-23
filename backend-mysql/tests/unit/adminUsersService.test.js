'use strict';

// Admin user management (AS9, AS11, C3, A1) with a mocked database.
const password = require('../../src/lib/password');
const service = require('../../src/modules/admin-users/service');
const { fakeDb, rows, ok, audits } = require('./support/fakeDb');
const { TEMP_PW, COMMON_PW } = require('../fixtures');

const CTX = { adminId: 1, ip: '::1', requestId: 'req-1' };
const U = {
  id: 9,
  public_id: 'u-9',
  email: 'meera@example.com',
  full_name: 'Meera',
  is_active: 1,
  password_changed_at: 't',
  last_login_at: null,
  created_at: 'c',
  role_id: 2,
  role_code: 'admin',
};

beforeEach(() => jest.spyOn(password, 'hashPassword').mockResolvedValue('argon-hash'));
afterEach(() => jest.restoreAllMocks());

function userDb({ user = U, grants = [{ slug: 'loans' }], businesses = [], emailTaken = 0, roleId = 3, extra = [] } = {}) {
  return fakeDb([
    ...extra,
    ['WHERE u.public_id = ?', user ? rows(user) : rows()],
    [/FROM admin_business_access g/, rows(...grants)],
    ['SELECT id, slug FROM businesses WHERE slug IN (?)', rows(...businesses)],
    ['SELECT COUNT(*) AS n FROM admin_users WHERE email = ?', rows({ n: String(emailTaken) })],
    ['SELECT id FROM roles WHERE code = ?', rows({ id: roleId })],
    ['INSERT INTO admin_users', ok(1, 9)],
    ['INSERT INTO admin_business_access', ok()],
    ['DELETE FROM admin_business_access', ok()],
    ['UPDATE admin_users SET', ok()],
    ['UPDATE admin_sessions SET revoked_at', ok(2)],
    [/SELECT COUNT\(\*\) AS n FROM enquiries/, rows({ n: '4' })],
    ['INSERT INTO audit_logs', ok()],
  ]);
}

describe('read', () => {
  test('getUser: serialised profile with company grants; no password data', async () => {
    const db = userDb({ grants: [{ slug: 'loans' }, { slug: 'insurance' }] });
    const u = await service.getUser(db, 'u-9');
    expect(u).toEqual({
      id: 'u-9',
      email: 'meera@example.com',
      name: 'Meera',
      role: 'admin',
      isActive: true,
      mustChangePassword: false,
      businesses: ['loans', 'insurance'],
      lastLoginAt: null,
      createdAt: 'c',
    });
    expect(JSON.stringify(u)).not.toMatch(/hash|password_/);
    expect(db.calls.every((c) => !c.sql.includes('FOR UPDATE'))).toBe(true);
  });

  test('getUser: unknown id → 404', async () => {
    await expect(service.getUser(userDb({ user: null }), 'u-x')).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  test('getUser forUpdate: user and grants are read with single-table locking reads', async () => {
    const db = userDb();
    await service.getUser(db, 'u-9', { forUpdate: true });
    expect(db.calls.map((c) => /FOR UPDATE$/.test(c.sql.trim()))).toEqual([true, true]);
    expect(db.calls[0].sql).not.toMatch(/JOIN roles/);
  });

  test('listUsers: every user with their own grants; temporary password flagged', async () => {
    const db = fakeDb([
      ['ORDER BY u.full_name, u.id', rows(U, { ...U, id: 10, public_id: 'u-10', password_changed_at: null, is_active: 0 })],
      [/FROM admin_business_access g/, (params) => rows(...(params[0] === 9 ? [{ slug: 'loans' }] : []))],
    ]);
    const list = await service.listUsers(db);
    expect(list.map((u) => [u.id, u.businesses, u.mustChangePassword, u.isActive])).toEqual([
      ['u-9', ['loans'], false, true],
      ['u-10', [], true, false],
    ]);
  });
});

describe('createUser (AS9)', () => {
  const create = (db, over = {}) =>
    service.createUser(db, { ctx: CTX, email: 'new@example.com', name: 'New', role: 'admin', password: TEMP_PW, businesses: [], ...over });

  test('a weak temporary password is refused before anything is written', async () => {
    const db = userDb();
    const err = await create(db, { password: COMMON_PW }).catch((e) => e);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION' });
    expect(err.errors.every((e) => e.field === 'temporaryPassword')).toBe(true);
    expect(db.calls).toHaveLength(0);
  });

  test('a new admin gets a temporary password (must change), grants, and an audit row without the password', async () => {
    const db = userDb({ businesses: [{ id: 4, slug: 'loans' }, { id: 5, slug: 'insurance' }] });
    await create(db, { businesses: ['loans', 'insurance', 'loans'] });
    const insert = db.find('INSERT INTO admin_users')[0];
    expect(insert.sql).toContain('NULL, ?)');
    expect(insert.params).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), 'new@example.com', 'New', 'argon-hash', 3, 1]);
    expect(db.find('SELECT id, slug FROM businesses')[0].params).toEqual([['loans', 'insurance']]); // de-duplicated
    expect(db.find('INSERT INTO admin_business_access').map((c) => c.params)).toEqual([
      [9, 4, 1],
      [9, 5, 1],
    ]);
    expect(audits(db)).toEqual([
      { adminId: 1, action: 'user.created', entityType: 'admin_user', entityId: insert.params[0], changes: { role: 'admin', businesses: ['insurance', 'loans'] } },
    ]);
    expect(JSON.stringify(db.calls)).not.toContain(TEMP_PW);
    expect(db.events).toEqual(['begin', 'commit', 'release']);
  });

  test('the first super_admin (CLI) may skip the temporary-password step', async () => {
    const db = userDb();
    await create(db, { role: 'super_admin', mustChangePassword: false });
    expect(db.find('INSERT INTO admin_users')[0].sql).toContain('NOW(3), ?)');
  });

  test('super_admin with company grants → 400 (scope is already all)', async () => {
    const err = await create(userDb(), { role: 'super_admin', businesses: ['loans'] }).catch((e) => e);
    expect(err.errors).toEqual([{ field: 'businesses', message: 'super_admin has access to all companies; do not set businesses' }]);
  });

  test('an unknown business slug → 400, rolled back', async () => {
    const db = userDb({ businesses: [{ id: 4, slug: 'loans' }] });
    const err = await create(db, { businesses: ['loans', 'nope'] }).catch((e) => e);
    expect(err.errors).toEqual([{ field: 'businesses', message: 'Unknown business' }]);
    expect(db.find('INSERT INTO admin_users')).toHaveLength(0);
    expect(db.events).toContain('rollback');
  });

  test('an e-mail already in use → 409 EMAIL_EXISTS', async () => {
    await expect(create(userDb({ emailTaken: 1 }))).rejects.toMatchObject({ status: 409, code: 'EMAIL_EXISTS' });
  });
});

describe('updateUser', () => {
  const update = (db, changes, actorPublicId = 'u-1') => service.updateUser(db, { ctx: CTX, actorPublicId, publicId: 'u-9', changes });

  test.each([
    ['change their own role', { role: 'viewer' }],
    ['deactivate themselves', { isActive: false }],
  ])('an admin cannot %s → 409', async (_l, changes) => {
    const db = userDb();
    await expect(update(db, changes, 'u-9')).rejects.toMatchObject({ status: 409, code: 'SELF_MODIFICATION_FORBIDDEN' });
    expect(db.find(/^\s*UPDATE /)).toHaveLength(0);
  });

  test('an admin may rename themselves, and setting their own unchanged role is allowed', async () => {
    const db = userDb();
    await update(db, { name: 'Meera K', role: 'admin' }, 'u-9');
    expect(db.find('UPDATE admin_users SET')[0].params).toEqual(['Meera K', 9]);
    expect(audits(db)[0]).toMatchObject({ action: 'user.updated', changes: { nameChanged: true } });
    expect(db.find('admin_sessions')).toHaveLength(0);
  });

  test('a role change revokes the user\'s sessions and is audited from → to', async () => {
    const db = userDb();
    await update(db, { role: 'viewer' });
    expect(db.find('UPDATE admin_users SET')[0].params).toEqual([3, 9]);
    expect(db.find('UPDATE admin_sessions')[0].params).toEqual([9, '']);
    expect(audits(db)[0].changes).toEqual({ role: { from: 'admin', to: 'viewer' }, sessionsRevoked: 2 });
    expect(db.find('DELETE FROM admin_business_access')).toHaveLength(0);
  });

  test('promotion to super_admin removes the now-redundant company grants', async () => {
    const db = userDb();
    await update(db, { role: 'super_admin' });
    expect(db.find('DELETE FROM admin_business_access')[0].params).toEqual([9]);
  });

  test('deactivation revokes sessions, keeps assignments (A1) and records how many open enquiries stay assigned', async () => {
    const db = userDb();
    await update(db, { isActive: false });
    expect(db.find('UPDATE admin_users SET')[0].sql).toContain('is_active = ?');
    expect(db.find(/UPDATE enquiries/)).toHaveLength(0);
    expect(audits(db)).toEqual([
      {
        adminId: 1,
        action: 'user.deactivated',
        entityType: 'admin_user',
        entityId: 'u-9',
        changes: { isActive: { from: true, to: false }, sessionsRevoked: 2, openAssignedEnquiries: 4 },
      },
    ]);
  });

  test('re-activation does not revoke sessions and is a plain update', async () => {
    const db = userDb({ user: { ...U, is_active: 0 } });
    await update(db, { isActive: true });
    expect(db.find('admin_sessions')).toHaveLength(0);
    expect(audits(db)[0]).toMatchObject({ action: 'user.updated', changes: { isActive: { from: false, to: true } } });
  });

  test('no actual change: nothing written or audited, current user returned', async () => {
    const db = userDb();
    const u = await update(db, { name: 'Meera', role: 'admin', isActive: true });
    expect(u.id).toBe('u-9');
    expect(db.find(/^\s*UPDATE /)).toHaveLength(0);
    expect(audits(db)).toHaveLength(0);
  });

  test('unknown user → 404', async () => {
    await expect(update(userDb({ user: null }), { name: 'x' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('setGrants (C3)', () => {
  test('grants are replaced and audited before → after (sorted)', async () => {
    const db = userDb({ grants: [{ slug: 'loans' }], businesses: [{ id: 6, slug: 'real-estate' }, { id: 5, slug: 'insurance' }] });
    await service.setGrants(db, { ctx: CTX, publicId: 'u-9', businesses: ['real-estate', 'insurance'] });
    expect(db.find('DELETE FROM admin_business_access')[0].params).toEqual([9]);
    expect(db.find('INSERT INTO admin_business_access').map((c) => c.params[1])).toEqual([6, 5]);
    expect(audits(db)[0]).toMatchObject({ action: 'user.grants_changed', changes: { from: ['loans'], to: ['insurance', 'real-estate'] } });
  });

  test('an empty list removes every grant', async () => {
    const db = userDb();
    await service.setGrants(db, { ctx: CTX, publicId: 'u-9', businesses: [] });
    expect(db.find('SELECT id, slug FROM businesses')).toHaveLength(0);
    expect(db.find('INSERT INTO admin_business_access')).toHaveLength(0);
    expect(audits(db)[0].changes).toEqual({ from: ['loans'], to: [] });
  });

  test('grants for a super_admin → 400, nothing deleted', async () => {
    const db = userDb({ user: { ...U, role_code: 'super_admin' } });
    await expect(service.setGrants(db, { ctx: CTX, publicId: 'u-9', businesses: ['loans'] })).rejects.toMatchObject({ status: 400 });
    expect(db.find(/^\s*DELETE /)).toHaveLength(0);
  });
});
