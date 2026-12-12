'use strict';

const f = require('../fixtures');

const h = require('./helpers');

let knex;
let pool;
let app;
const u = {};
const s = {};

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  app = h.makeApp(pool);
  u.super = await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  u.loans = await h.createUser(pool, { email: 'loans@test.local', name: 'Loans Admin', role: 'admin', businesses: ['loans'] });
  u.viewer = await h.createUser(pool, { email: 'viewer@test.local', name: 'Loans Viewer', role: 'viewer', businesses: ['loans'] });
  for (const k of ['super', 'loans', 'viewer']) s[k] = await h.login(pool, `${k}@test.local`);
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

const noSecrets = (body) => expect(JSON.stringify(body)).not.toMatch(/argon2|password_hash|passwordHash|temporaryPassword/);

describe('route inventory: every admin route denies anonymous access', () => {
  test('401 without a session for all methods and paths', async () => {
    const id = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
    const routes = [
      ['get', '/auth/me'], ['post', '/auth/logout'], ['post', '/auth/logout-all'], ['post', '/auth/change-password'],
      ['get', '/enquiries'], ['get', `/enquiries/${id}`], ['patch', `/enquiries/${id}`], ['delete', `/enquiries/${id}`],
      ['get', `/enquiries/${id}/notes`], ['post', `/enquiries/${id}/notes`], ['get', '/assignees?business=loans'],
      ['get', '/businesses'], ['post', '/businesses'], ['patch', '/businesses/loans'],
      ['get', '/users'], ['post', '/users'], ['get', `/users/${id}`], ['patch', `/users/${id}`], ['delete', `/users/${id}`],
      ['put', `/users/${id}/businesses`], ['get', '/audit-logs'],
    ];
    for (const [method, path] of routes) {
      const res = await h.request(app)[method](`${h.ADMIN}${path}`);
      expect([method, path, res.status]).toEqual([method, path, 401]);
    }
  });
});

describe('users management (users.manage, super_admin only)', () => {
  test('non-super → 403 for every users route', async () => {
    for (const sess of [s.loans, s.viewer]) {
      expect((await h.as(app, sess).get('/users')).status).toBe(403);
      expect((await h.as(app, sess).post('/users').send({})).status).toBe(403);
      expect((await h.as(app, sess).put(`/users/${u.loans.id}/businesses`).send({ businesses: [] })).status).toBe(403);
    }
  });

  test('create with temporary password: 201, must change at first login, audited without secrets', async () => {
    const res = await h.as(app, s.super).post('/users').send({
      email: 'New.Admin@Test.Local',
      name: 'New Admin',
      role: 'admin',
      temporaryPassword: f.TEMP_PW,
      businesses: ['insurance', 'loans'],
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ email: 'new.admin@test.local', role: 'admin', mustChangePassword: true, isActive: true, businesses: ['insurance', 'loans'] });
    noSecrets(res.body);
    const audit = await h.auditRows(pool, 'user.created', res.body.data.id);
    expect(audit[0].changes).toEqual({ role: 'admin', businesses: ['insurance', 'loans'] });
    expect(JSON.stringify(audit)).not.toContain(f.TEMP_PW);
    const first = await h.login(pool, 'new.admin@test.local', f.TEMP_PW);
    expect(first.body.data.user.mustChangePassword).toBe(true);
  });

  test('validation: weak password, duplicate email, grants for super_admin, unknown business', async () => {
    const base = { email: 'x1@test.local', name: 'X One', role: 'admin', temporaryPassword: f.TEMP_PW };
    const weak = await h.as(app, s.super).post('/users').send({ ...base, temporaryPassword: f.COMMON_PW_2 });
    expect(weak.status).toBe(400);
    expect(weak.body.errors[0]).toEqual({ field: 'temporaryPassword', message: 'Password is too common' });
    expect((await h.as(app, s.super).post('/users').send({ ...base, email: 'loans@test.local' })).status).toBe(409);
    expect((await h.as(app, s.super).post('/users').send({ ...base, role: 'super_admin', businesses: ['loans'] })).status).toBe(400);
    expect((await h.as(app, s.super).post('/users').send({ ...base, businesses: ['nope'] })).status).toBe(400);
    expect((await h.as(app, s.super).post('/users').send({ ...base, role: 'owner' })).status).toBe(400);
    expect((await h.as(app, s.super).post('/users').send({ ...base, isActive: false })).status).toBe(400);
  });

  test('service can create a user without company grants (CLI path)', async () => {
    const { createUser } = require('../../src/modules/admin-users/service');
    const created = await createUser(pool, {
      ctx: { adminId: null, ip: null, requestId: null },
      email: 'cli-super@test.local',
      name: 'Cli Super',
      role: 'super_admin',
      password: h.PW,
      mustChangePassword: false,
    });
    expect(created).toMatchObject({ role: 'super_admin', businesses: [], mustChangePassword: false });
  });

  test('list and get never expose password hashes', async () => {
    const list = await h.as(app, s.super).get('/users');
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThanOrEqual(3);
    noSecrets(list.body);
    const one = await h.as(app, s.super).get(`/users/${u.loans.id}`);
    expect(one.body.data).toMatchObject({ id: u.loans.id, businesses: ['loans'], role: 'admin' });
    expect((await h.as(app, s.super).get('/users/3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e')).status).toBe(404);
  });

  test('no self-demotion or self-deactivation (409)', async () => {
    expect((await h.as(app, s.super).patch(`/users/${u.super.id}`).send({ role: 'admin' })).status).toBe(409);
    expect((await h.as(app, s.super).patch(`/users/${u.super.id}`).send({ isActive: false })).status).toBe(409);
    expect((await h.as(app, s.super).delete(`/users/${u.super.id}`)).status).toBe(409);
    const rename = await h.as(app, s.super).patch(`/users/${u.super.id}`).send({ name: 'Super Prime' });
    expect(rename.body.data.name).toBe('Super Prime');
    expect((await h.auditRows(pool, 'user.updated', u.super.id))[0].changes).toEqual({ nameChanged: true });
  });

  test('role change revokes the target user\'s sessions; promotion to super_admin clears grants', async () => {
    const target = await h.createUser(pool, { email: 'promote@test.local', name: 'Promote Me', role: 'viewer', businesses: ['loans'] });
    const ts = await h.login(pool, 'promote@test.local');
    const res = await h.as(app, s.super).patch(`/users/${target.id}`).send({ role: 'admin' });
    expect(res.status).toBe(200);
    expect((await h.as(app, ts).get('/auth/me')).status).toBe(401);
    const audit = await h.auditRows(pool, 'user.updated', target.id);
    expect(audit[0].changes).toEqual({ role: { from: 'viewer', to: 'admin' }, sessionsRevoked: 1 });
    const sup = await h.as(app, s.super).patch(`/users/${target.id}`).send({ role: 'super_admin' });
    expect(sup.body.data).toMatchObject({ role: 'super_admin', businesses: [] });
    // Same values → no change and no audit.
    const n = (await h.auditRows(pool, 'user.updated', target.id)).length;
    await h.as(app, s.super).patch(`/users/${target.id}`).send({ role: 'super_admin', isActive: true });
    expect((await h.auditRows(pool, 'user.updated', target.id)).length).toBe(n);
  });

  test('DELETE deactivates (never hard-deletes) and revokes sessions; reactivation allowed', async () => {
    const target = await h.createUser(pool, { email: 'leaver@test.local', name: 'Leaver', role: 'admin', businesses: ['loans'] });
    const ts = await h.login(pool, 'leaver@test.local');
    const res = await h.as(app, s.super).delete(`/users/${target.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.isActive).toBe(false);
    expect((await h.as(app, ts).get('/auth/me')).status).toBe(401);
    const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM admin_users WHERE public_id = ?', [target.id]);
    expect(Number(row.n)).toBe(1);
    expect((await h.auditRows(pool, 'user.deactivated', target.id))[0].changes).toMatchObject({ isActive: { from: true, to: false }, openAssignedEnquiries: 0 });
    const loginRes = await h.request(h.makeApp(pool)).post(`${h.ADMIN}/auth/login`).send({ email: 'leaver@test.local', password: h.PW });
    expect(loginRes.status).toBe(401);
    expect((await h.as(app, s.super).patch(`/users/${target.id}`).send({ isActive: true })).body.data.isActive).toBe(true);
  });

  test('deactivation keeps assignments (A1 pending) and audits the number of open enquiries still assigned', async () => {
    const t = await h.createUser(pool, { email: 'leaver-open@test.local', name: 'Leaver Open', role: 'admin', businesses: ['loans'] });
    const [[admin]] = await pool.query('SELECT id FROM admin_users WHERE public_id = ?', [t.id]);
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push(await h.insertEnquiry(pool, { business: 'loans', deleted: i === 3 }));
    await pool.query('UPDATE enquiries SET assigned_admin_id = ? WHERE public_id IN (?)', [admin.id, ids]);
    await pool.query("UPDATE enquiries SET status_id = (SELECT id FROM enquiry_statuses WHERE code = 'closed') WHERE public_id = ?", [ids[2]]);
    // Open: ids[0] and ids[1]. Not counted: ids[2] (closed, terminal) and ids[3] (deleted).
    expect((await h.as(app, s.super).patch(`/users/${t.id}`).send({ isActive: false })).status).toBe(200);
    expect((await h.auditRows(pool, 'user.deactivated', t.id))[0].changes).toMatchObject({ openAssignedEnquiries: 2 });
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM enquiries WHERE assigned_admin_id = ?', [admin.id]);
    expect(Number(n)).toBe(4); // nothing was unassigned
    const list = await h.as(app, s.super).get(`/enquiries?assignedTo=${t.id}`);
    expect(list.body.meta.total).toBe(3); // staff find them to reassign (deleted rows are never listed)
  });

  test('PUT grants replaces company access; applies on the next request; audited', async () => {
    const before = await h.as(app, s.viewer).get('/businesses');
    expect(before.body.data.map((b) => b.slug)).toEqual(['loans']);
    const res = await h.as(app, s.super).put(`/users/${u.viewer.id}/businesses`).send({ businesses: ['insurance', 'insurance'] });
    expect(res.body.data.businesses).toEqual(['insurance']);
    const after = await h.as(app, s.viewer).get('/businesses');
    expect(after.body.data.map((b) => b.slug)).toEqual(['insurance']);
    expect((await h.auditRows(pool, 'user.grants_changed', u.viewer.id))[0].changes).toEqual({ from: ['loans'], to: ['insurance'] });
    expect((await h.as(app, s.super).put(`/users/${u.super.id}/businesses`).send({ businesses: ['loans'] })).status).toBe(400);
    await h.as(app, s.super).put(`/users/${u.viewer.id}/businesses`).send({ businesses: [] });
    expect((await h.as(app, s.viewer).get('/businesses')).body.data).toEqual([]);
  });
});

describe('businesses', () => {
  test('super sees all six; company admin sees granted only', async () => {
    const all = await h.as(app, s.super).get('/businesses');
    expect(all.body.data.map((b) => b.name)).toEqual(['Group of Companies', 'Insurance', 'Mutual Funds', 'Loans', 'Real Estate', 'Web and Digital']);
    expect((await h.as(app, s.loans).get('/businesses')).body.data).toEqual([{ slug: 'loans', name: 'Loans', isActive: true, sortOrder: 4 }]);
  });

  test('create/update require businesses.manage', async () => {
    expect((await h.as(app, s.loans).post('/businesses').send({ slug: 'x', name: 'X' })).status).toBe(403);
    expect((await h.as(app, s.loans).patch('/businesses/loans').send({ name: 'Y' })).status).toBe(403);
  });

  test('rename is allowed (PC1 rejected) and audited; duplicates → 409; unknown → 404', async () => {
    const r = await h.as(app, s.super).patch('/businesses/loans').send({ name: 'Loans & Credit', sortOrder: 4 });
    expect(r.status).toBe(200);
    expect(r.body.data.name).toBe('Loans & Credit');
    expect((await h.auditRows(pool, 'business.updated', 'loans'))[0].changes).toEqual({ name: { from: 'Loans', to: 'Loans & Credit' } });
    expect((await h.as(app, s.super).patch('/businesses/loans').send({ name: 'Insurance' })).status).toBe(409);
    expect((await h.as(app, s.super).patch('/businesses/loans').send({ name: 'Loans', isActive: false })).body.data).toMatchObject({ name: 'Loans', isActive: false });
    await h.as(app, s.super).patch('/businesses/loans').send({ isActive: true });
    expect((await h.as(app, s.super).patch('/businesses/nope').send({ name: 'Z' })).status).toBe(404);
    expect((await h.as(app, s.super).patch('/businesses/loans').send({})).status).toBe(400);
  });

  test('sort order change is audited', async () => {
    const r = await h.as(app, s.super).patch('/businesses/real-estate').send({ sortOrder: 7 });
    expect(r.body.data.sortOrder).toBe(7);
    expect((await h.auditRows(pool, 'business.updated', 'real-estate'))[0].changes).toEqual({ sortOrder: { from: 5, to: 7 } });
    await h.as(app, s.super).patch('/businesses/real-estate').send({ sortOrder: 5 });
    const n = (await h.auditRows(pool, 'business.updated', 'real-estate')).length;
    const same = await h.as(app, s.super).patch('/businesses/real-estate').send({ name: 'Real Estate', sortOrder: 5, isActive: true });
    expect(same.status).toBe(200);
    expect((await h.auditRows(pool, 'business.updated', 'real-estate')).length).toBe(n); // no-op: no audit
  });

  test('create business: 201 + audit; duplicate slug → 409', async () => {
    const c = await h.as(app, s.super).post('/businesses').send({ slug: 'test-co', name: 'Test Co', sortOrder: 9 });
    expect(c.status).toBe(201);
    expect(c.body.data).toEqual({ slug: 'test-co', name: 'Test Co', isActive: true, sortOrder: 9 });
    expect((await h.auditRows(pool, 'business.created', 'test-co'))).toHaveLength(1);
    expect((await h.as(app, s.super).post('/businesses').send({ slug: 'test-co', name: 'Other' })).status).toBe(409);
  });
});

describe('audit log API (audit.read, super_admin only)', () => {
  test('non-super → 403', async () => {
    expect((await h.as(app, s.loans).get('/audit-logs')).status).toBe(403);
  });

  test('lists and filters; contains no secrets', async () => {
    const all = await h.as(app, s.super).get('/audit-logs?limit=100');
    expect(all.status).toBe(200);
    expect(all.body.meta.total).toBeGreaterThan(5);
    noSecrets(all.body);
    const created = await h.as(app, s.super).get('/audit-logs?action=user.created&entityType=admin_user');
    expect(created.body.data.every((r) => r.action === 'user.created')).toBe(true);
    const one = await h.as(app, s.super).get(`/audit-logs?entityId=${u.super.id}&from=2000-01-01&to=2999-01-01`);
    expect(one.body.data.length).toBeGreaterThan(0);
    expect(one.body.data[0]).toEqual(expect.objectContaining({ id: expect.any(String), createdAt: expect.any(String) }));
    expect((await h.as(app, s.super).get('/audit-logs?action=DROP TABLE')).status).toBe(400);
  });
});

describe('locking reads: admin user changes after a lock wait (MySQL 8 and TiDB)', () => {
  const lockUser = 'SELECT id FROM admin_users WHERE public_id = ? FOR UPDATE';

  test('DELETE /users/:id that waited for the row lock sees the committed deactivation: no second change or audit row', async () => {
    const t = await h.createUser(pool, { email: 'race-deactivate@test.local', name: 'Race Deactivate', role: 'admin', businesses: ['loans'] });
    const res = await h.commitWhileRequestWaits(
      pool,
      { lockSql: lockUser, lockParams: [t.id], writes: [['UPDATE admin_users SET is_active = FALSE WHERE public_id = ?', [t.id]]] },
      (p) => h.as(h.makeApp(p), s.super).delete(`/users/${t.id}`),
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: t.id, isActive: false });
    expect(await h.auditRows(pool, 'user.deactivated', t.id)).toHaveLength(0);
  });

  test('PATCH role that waited for the row lock sees the committed role: a no-op, no audit row', async () => {
    const t = await h.createUser(pool, { email: 'race-role@test.local', name: 'Race Role', role: 'admin', businesses: ['loans'] });
    const res = await h.commitWhileRequestWaits(
      pool,
      {
        lockSql: lockUser,
        lockParams: [t.id],
        writes: [["UPDATE admin_users SET role_id = (SELECT id FROM roles WHERE code = 'viewer') WHERE public_id = ?", [t.id]]],
      },
      (p) => h.as(h.makeApp(p), s.super).patch(`/users/${t.id}`).send({ role: 'viewer' }),
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: t.id, role: 'viewer' });
    expect(await h.auditRows(pool, 'user.updated', t.id)).toHaveLength(0);
  });

  test('PATCH name that waited for the row lock returns the company grants committed meanwhile', async () => {
    const t = await h.createUser(pool, { email: 'race-grants@test.local', name: 'Race Grants', role: 'admin', businesses: ['loans'] });
    const res = await h.commitWhileRequestWaits(
      pool,
      {
        lockSql: lockUser,
        lockParams: [t.id],
        writes: [
          ['DELETE FROM admin_business_access WHERE admin_id = (SELECT id FROM admin_users WHERE public_id = ?)', [t.id]],
          [
            "INSERT INTO admin_business_access (admin_id, business_id) SELECT u.id, b.id FROM admin_users u, businesses b WHERE u.public_id = ? AND b.slug = 'insurance'",
            [t.id],
          ],
        ],
      },
      (p) => h.as(h.makeApp(p), s.super).patch(`/users/${t.id}`).send({ name: 'Race Grants Renamed' }),
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: t.id, name: 'Race Grants Renamed', businesses: ['insurance'] });
    expect(await h.auditRows(pool, 'user.updated', t.id)).toHaveLength(1);
  });
  test('PUT grants that waited for the row lock audits the grants committed meanwhile as "from", and returns the new grants', async () => {
    const t = await h.createUser(pool, { email: 'race-setgrants@test.local', name: 'Race Set Grants', role: 'admin', businesses: ['loans'] });
    const res = await h.commitWhileRequestWaits(
      pool,
      {
        lockSql: lockUser,
        lockParams: [t.id],
        writes: [
          ['DELETE FROM admin_business_access WHERE admin_id = (SELECT id FROM admin_users WHERE public_id = ?)', [t.id]],
          [
            "INSERT INTO admin_business_access (admin_id, business_id) SELECT u.id, b.id FROM admin_users u, businesses b WHERE u.public_id = ? AND b.slug = 'insurance'",
            [t.id],
          ],
        ],
      },
      (p) => h.as(h.makeApp(p), s.super).put(`/users/${t.id}/businesses`).send({ businesses: ['real-estate'] }),
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: t.id, businesses: ['real-estate'] });
    const audit = await h.auditRows(pool, 'user.grants_changed', t.id);
    expect(audit.map((a) => a.changes)).toEqual([{ from: ['insurance'], to: ['real-estate'] }]);
  });
});

describe('locking reads: business changes after a lock wait (MySQL 8 and TiDB)', () => {
  const lockBusiness = 'SELECT id FROM businesses WHERE slug = ? FOR UPDATE';

  test('PATCH that waited for the row lock sees the committed rename: a no-op, no audit row, current values returned', async () => {
    await h.as(app, s.super).post('/businesses').send({ slug: 'race-co', name: 'Race Co', sortOrder: 20 });
    const res = await h.commitWhileRequestWaits(
      pool,
      { lockSql: lockBusiness, lockParams: ['race-co'], writes: [["UPDATE businesses SET name = 'Race Co Renamed', sort_order = 21 WHERE slug = 'race-co'"]] },
      (p) => h.as(h.makeApp(p), s.super).patch('/businesses/race-co').send({ name: 'Race Co Renamed' }),
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ slug: 'race-co', name: 'Race Co Renamed', isActive: true, sortOrder: 21 });
    expect(await h.auditRows(pool, 'business.updated', 'race-co')).toHaveLength(0);
  });

  test('PATCH that waited for the row lock audits the committed value as "from"', async () => {
    await h.as(app, s.super).post('/businesses').send({ slug: 'race-co-two', name: 'Race Co Two', sortOrder: 22 });
    const res = await h.commitWhileRequestWaits(
      pool,
      { lockSql: lockBusiness, lockParams: ['race-co-two'], writes: [["UPDATE businesses SET sort_order = 23 WHERE slug = 'race-co-two'"]] },
      (p) => h.as(h.makeApp(p), s.super).patch('/businesses/race-co-two').send({ sortOrder: 24 }),
    );
    expect(res.status).toBe(200);
    expect(res.body.data.sortOrder).toBe(24);
    expect((await h.auditRows(pool, 'business.updated', 'race-co-two')).map((a) => a.changes)).toEqual([{ sortOrder: { from: 23, to: 24 } }]);
  });
});
