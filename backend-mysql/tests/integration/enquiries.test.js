'use strict';

const h = require('./helpers');

let knex;
let pool;
let app;
const u = {}; // users
const s = {}; // sessions
const e = {}; // enquiry public ids

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  app = h.makeApp(pool);
  u.super = await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  u.super2 = await h.createUser(pool, { email: 'super2@test.local', name: 'Super Two', role: 'super_admin' });
  u.loans = await h.createUser(pool, { email: 'loans@test.local', name: 'Loans Admin', role: 'admin', businesses: ['loans'] });
  u.loans2 = await h.createUser(pool, { email: 'loans2@test.local', name: 'Loans Admin Two', role: 'admin', businesses: ['loans'] });
  u.ins = await h.createUser(pool, { email: 'ins@test.local', name: 'Insurance Admin', role: 'admin', businesses: ['insurance'] });
  u.viewer = await h.createUser(pool, { email: 'viewer@test.local', name: 'Loans Viewer', role: 'viewer', businesses: ['loans'] });
  u.none = await h.createUser(pool, { email: 'none@test.local', name: 'No Grants', role: 'admin' });
  u.inactive = await h.createUser(pool, { email: 'gone@test.local', name: 'Gone Admin', role: 'admin', businesses: ['loans'] });
  await pool.query('UPDATE admin_users SET is_active = FALSE WHERE public_id = ?', [u.inactive.id]);
  for (const k of ['super', 'loans', 'ins', 'viewer', 'none']) s[k] = await h.login(pool, `${k}@test.local`);

  e.loans = await h.insertEnquiry(pool, { business: 'loans', name: 'Loan Seeker', mobile: '9000000001', subject: 'Home loan' });
  e.loans2 = await h.insertEnquiry(pool, { business: 'loans', name: 'Second Loan', mobile: '9000000002' });
  e.ins = await h.insertEnquiry(pool, { business: 'insurance', name: 'Policy Buyer', mobile: '9000000003', message: 'Need cover 50%_off' });
  e.unassigned = await h.insertEnquiry(pool, { name: 'General Visitor', mobile: '9000000004' });
  e.deleted = await h.insertEnquiry(pool, { business: 'loans', deleted: true, name: 'Deleted Row', mobile: '9000000005' });
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

const ids = (res) => res.body.data.map((x) => x.id).sort();

describe('scoped listing (C3, C8, §4.6.3)', () => {
  test('super_admin sees every company plus Unassigned, never soft-deleted', async () => {
    const res = await h.as(app, s.super).get('/enquiries');
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual([e.loans, e.loans2, e.ins, e.unassigned].sort());
    expect(res.body.meta).toEqual({ page: 1, limit: 20, total: 4 });
    const un = await h.as(app, s.super).get('/enquiries?business=unassigned');
    expect(ids(un)).toEqual([e.unassigned]);
    expect(un.body.data[0].business).toBeNull();
  });

  test('company admin sees only granted companies; Unassigned and other companies excluded everywhere', async () => {
    const res = await h.as(app, s.loans).get('/enquiries');
    expect(ids(res)).toEqual([e.loans, e.loans2].sort());
    expect(res.body.meta.total).toBe(2);
    expect((await h.as(app, s.loans).get('/enquiries?business=unassigned')).body.data).toEqual([]);
    const other = await h.as(app, s.loans).get('/enquiries?business=insurance');
    expect(other.body).toMatchObject({ data: [], meta: { total: 0 } });
    // Search never bypasses scope.
    expect((await h.as(app, s.loans).get('/enquiries?q=Policy')).body.data).toEqual([]);
    expect((await h.as(app, s.loans).get('/enquiries?q=General')).body.data).toEqual([]);
    expect(ids(await h.as(app, s.loans).get('/enquiries?q=Home'))).toEqual([e.loans]);
  });

  test('viewer reads granted company; admin without grants sees nothing', async () => {
    expect(ids(await h.as(app, s.viewer).get('/enquiries'))).toEqual([e.loans, e.loans2].sort());
    expect((await h.as(app, s.none).get('/enquiries')).body).toMatchObject({ data: [], meta: { total: 0 } });
  });

  test('filters, search wildcards, sorting and pagination', async () => {
    const q = await h.as(app, s.super).get('/enquiries?q=' + encodeURIComponent('50%_off'));
    expect(ids(q)).toEqual([e.ins]);
    // Wildcards are literal: '%' and '_' match only text containing them (unescaped they would match all 4).
    expect(ids(await h.as(app, s.super).get('/enquiries?q=' + encodeURIComponent('%')))).toEqual([e.ins]);
    expect(ids(await h.as(app, s.super).get('/enquiries?q=_'))).toEqual([e.ins]);
    expect((await h.as(app, s.super).get('/enquiries?status=new')).body.meta.total).toBe(4);
    expect((await h.as(app, s.super).get('/enquiries?status=closed')).body.meta.total).toBe(0);
    const page = await h.as(app, s.super).get('/enquiries?limit=1&page=2&sort=createdAt:asc');
    expect(page.body.data).toHaveLength(1);
    expect(page.body.meta).toEqual({ page: 2, limit: 1, total: 4 });
    const range = await h.as(app, s.super).get('/enquiries?from=2000-01-01&to=2999-12-31T00:00:00Z');
    expect(range.body.meta.total).toBe(4);
    expect((await h.as(app, s.super).get('/enquiries?assignedTo=' + u.loans.id)).body.data).toEqual([]);
  });

  test('invalid query parameters → 400', async () => {
    for (const qs of ['limit=101', 'page=0', 'status=open', 'sort=name', 'business=Bad Slug', 'q=' + 'x'.repeat(101), 'extra=1', 'assignedTo=nope']) {
      const res = await h.as(app, s.super).get(`/enquiries?${qs}`);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Validation failed');
    }
  });

  test('unknown query or body keys get a fixed "Unknown field" error that never echoes the key (8.1)', async () => {
    const key = '<script>alert(1)</script>';
    const q = await h.as(app, s.super).get(`/enquiries?${encodeURIComponent(key)}=1`);
    expect(q.status).toBe(400);
    expect(q.body.errors).toEqual([{ field: '(body)', message: 'Unknown field' }]);
    expect(q.text).not.toContain('script');
    const b = await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ statusCode: 'new', [key]: 1 });
    expect(b.status).toBe(400);
    expect(b.body.errors).toEqual([{ field: '(body)', message: 'Unknown field' }]);
    expect(b.text).not.toContain('script');
  });
});

describe('single record scope (404 + scope.denied)', () => {
  test('detail: in scope 200; other company, Unassigned and soft-deleted → 404', async () => {
    const ok = await h.as(app, s.loans).get(`/enquiries/${e.loans}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ id: e.loans, name: 'Loan Seeker', mobile: '9000000001', status: 'new', business: { slug: 'loans', name: 'Loans' }, assignedTo: null });
    for (const id of [e.ins, e.unassigned, e.deleted]) {
      expect((await h.as(app, s.loans).get(`/enquiries/${id}`)).status).toBe(404);
    }
    const denied = await h.auditRows(pool, 'scope.denied', e.ins);
    expect(denied).toHaveLength(1);
    expect(denied[0].changes).toEqual({ operation: 'read' });
    expect(JSON.stringify(denied)).not.toContain('Policy Buyer');
    expect((await h.as(app, s.super).get(`/enquiries/${e.unassigned}`)).status).toBe(200);
    expect((await h.as(app, s.super).get(`/enquiries/${e.deleted}`)).status).toBe(404);
    expect((await h.as(app, s.super).get('/enquiries/not-a-uuid')).status).toBe(400);
  });
});

describe('status changes (AS5)', () => {
  test('all four statuses can be set by enquiries.update; every change audited', async () => {
    for (const code of ['in_progress', 'closed', 'spam', 'new']) {
      const res = await h.as(app, s.loans).patch(`/enquiries/${e.loans2}`).send({ statusCode: code });
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe(code);
    }
    const audit = await h.auditRows(pool, 'enquiry.status_changed', e.loans2);
    expect(audit.map((a) => a.changes)).toEqual([
      { from: 'new', to: 'in_progress' },
      { from: 'in_progress', to: 'closed' },
      { from: 'closed', to: 'spam' },
      { from: 'spam', to: 'new' },
    ]);
    const [[actor]] = await pool.query('SELECT id FROM admin_users WHERE public_id = ?', [u.loans.id]);
    expect(audit.every((a) => a.admin_id === actor.id)).toBe(true);
  });

  test('setting the same status is a no-op (no audit row)', async () => {
    const before = (await h.auditRows(pool, 'enquiry.status_changed', e.loans2)).length;
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.loans2}`).send({ statusCode: 'new' })).status).toBe(200);
    expect((await h.auditRows(pool, 'enquiry.status_changed', e.loans2)).length).toBe(before);
  });

  test('viewer → 403; out of scope → 404; invalid status or empty/extra body → 400', async () => {
    expect((await h.as(app, s.viewer).patch(`/enquiries/${e.loans}`).send({ statusCode: 'closed' })).status).toBe(403);
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.ins}`).send({ statusCode: 'closed' })).status).toBe(404);
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.unassigned}`).send({ statusCode: 'closed' })).status).toBe(404);
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ statusCode: 'CLOSED' })).status).toBe(400);
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({})).status).toBe(400);
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ fullName: 'x' })).status).toBe(400);
    const [[row]] = await pool.query("SELECT s.code FROM enquiries e JOIN enquiry_statuses s ON s.id = e.status_id WHERE e.public_id = ?", [e.ins]);
    expect(row.code).toBe('new');
    const denied = await h.auditRows(pool, 'scope.denied', e.ins);
    expect(denied.map((d) => d.changes.operation)).toContain('update');
  });
});

describe('assignment (AS11)', () => {
  test('eligible same-company admin or super_admin can be assigned; audited', async () => {
    const res = await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: u.loans2.id });
    expect(res.status).toBe(200);
    expect(res.body.data.assignedTo).toEqual({ id: u.loans2.id, name: 'Loans Admin Two' });
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: u.super.id })).status).toBe(200);
    const audit = await h.auditRows(pool, 'enquiry.assigned', e.loans);
    expect(audit.map((a) => a.changes)).toEqual([
      { from: null, to: u.loans2.id },
      { from: u.loans2.id, to: u.super.id },
    ]);
  });

  test('assignee without company access, viewer or inactive user → 409', async () => {
    for (const who of [u.ins, u.viewer, u.inactive, u.none]) {
      const res = await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: who.id });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ASSIGNEE_SCOPE_CONFLICT');
    }
  });

  test('unknown or malformed assignee id → 400', async () => {
    const unknown = await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.errors).toEqual([{ field: 'assignedAdminId', message: 'Unknown user' }]);
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: 'abc' })).status).toBe(400);
  });

  test('un-assigning (null) is allowed in scope', async () => {
    const res = await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: null });
    expect(res.status).toBe(200);
    expect(res.body.data.assignedTo).toBeNull();
  });

  test('Unassigned enquiries: only super_admin may assign, and only to a super_admin (C8)', async () => {
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.unassigned}`).send({ assignedAdminId: u.loans.id })).status).toBe(404);
    const toAdmin = await h.as(app, s.super).patch(`/enquiries/${e.unassigned}`).send({ assignedAdminId: u.loans.id });
    expect(toAdmin.status).toBe(409);
    const toSuper = await h.as(app, s.super).patch(`/enquiries/${e.unassigned}`).send({ assignedAdminId: u.super2.id });
    expect(toSuper.status).toBe(200);
  });

  test('viewer cannot assign (403)', async () => {
    expect((await h.as(app, s.viewer).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: u.loans.id })).status).toBe(403);
  });
});

describe('classification (C8, conflicting reassignment → 409)', () => {
  test('only enquiries.classify (super_admin) may change the business', async () => {
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ businessSlug: 'insurance' })).status).toBe(403);
    expect((await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ statusCode: 'closed', businessSlug: 'insurance' })).status).toBe(403);
  });

  test('re-classifying when the current assignee would lose access → 409, unless reassigned in the same request', async () => {
    await h.as(app, s.loans).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: u.loans.id });
    const conflict = await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: 'insurance' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('ASSIGNEE_SCOPE_CONFLICT');
    const [[still]] = await pool.query('SELECT b.slug FROM enquiries e JOIN businesses b ON b.id = e.business_id WHERE e.public_id = ?', [e.loans]);
    expect(still.slug).toBe('loans');

    const ok = await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: 'insurance', assignedAdminId: u.ins.id });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ business: { slug: 'insurance' }, assignedTo: { id: u.ins.id } });
    expect((await h.auditRows(pool, 'enquiry.classified', e.loans)).map((a) => a.changes)).toEqual([{ from: 'loans', to: 'insurance' }]);
    // The loans admin has now lost visibility.
    expect((await h.as(app, s.loans).get(`/enquiries/${e.loans}`)).status).toBe(404);
  });

  test('un-classifying to Unassigned with a non-super assignee → 409; with null assignee → 200', async () => {
    expect((await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: null })).status).toBe(409);
    const ok = await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: null, assignedAdminId: null });
    expect(ok.status).toBe(200);
    expect(ok.body.data.business).toBeNull();
    // Back to loans for later tests; an enquiry with no assignee re-classifies freely.
    expect((await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: 'loans' })).status).toBe(200);
  });

  test('no-op changes write no audit rows; an assignee who keeps access does not block re-classification', async () => {
    const audits = async () => (await pool.query('SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id = ?', [e.loans]))[0][0].n;
    await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ assignedAdminId: u.super2.id });
    const n = Number(await audits());
    const same = await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: 'loans', assignedAdminId: u.super2.id });
    expect(same.status).toBe(200);
    expect(Number(await audits())).toBe(n);
    // super_admin assignee has access to every company: re-classify without reassigning is fine.
    const moved = await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: 'mutual-funds' });
    expect(moved.body.data).toMatchObject({ business: { slug: 'mutual-funds' }, assignedTo: { id: u.super2.id } });
    await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: 'loans', assignedAdminId: null });
  });

  test('unknown business → 400', async () => {
    const res = await h.as(app, s.super).patch(`/enquiries/${e.loans}`).send({ businessSlug: 'no-such-business' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'businessSlug', message: 'Unknown business' }]);
  });
});

describe('notes', () => {
  test('add (enquiries.update) and list via parent scope; audited without note text', async () => {
    const add = await h.as(app, s.loans).post(`/enquiries/${e.loans2}/notes`).send({ note: 'Called back, interested' });
    expect(add.status).toBe(201);
    expect(add.body.data.note).toBe('Called back, interested');
    const list = await h.as(app, s.viewer).get(`/enquiries/${e.loans2}/notes`);
    expect(list.body.data).toEqual([expect.objectContaining({ note: 'Called back, interested', author: { id: u.loans.id, name: 'Loans Admin' } })]);
    const audit = await h.auditRows(pool, 'enquiry.note_added', e.loans2);
    expect(JSON.stringify(audit)).not.toContain('Called back');
  });

  test('viewer cannot write (403); other company → 404; invalid note → 400', async () => {
    expect((await h.as(app, s.viewer).post(`/enquiries/${e.loans2}/notes`).send({ note: 'x' })).status).toBe(403);
    expect((await h.as(app, s.ins).post(`/enquiries/${e.loans2}/notes`).send({ note: 'x' })).status).toBe(404);
    expect((await h.as(app, s.ins).get(`/enquiries/${e.loans2}/notes`)).status).toBe(404);
    expect((await h.as(app, s.loans).post(`/enquiries/${e.loans2}/notes`).send({ note: '   ' })).status).toBe(400);
    expect((await h.as(app, s.loans).post(`/enquiries/${e.loans2}/notes`).send({ note: 'x'.repeat(2001) })).status).toBe(400);
  });
});

describe('soft delete (D3, AS6)', () => {
  test('only enquiries.delete; row kept with deleted_at; audited; then hidden everywhere', async () => {
    expect((await h.as(app, s.loans).delete(`/enquiries/${e.loans2}`)).status).toBe(403);
    expect((await h.as(app, s.viewer).delete(`/enquiries/${e.loans2}`)).status).toBe(403);
    const res = await h.as(app, s.super).delete(`/enquiries/${e.loans2}`);
    expect(res.status).toBe(200);
    const [[row]] = await pool.query('SELECT deleted_at, full_name FROM enquiries WHERE public_id = ?', [e.loans2]);
    expect(row.deleted_at).not.toBeNull();
    expect(row.full_name).toBe('Second Loan'); // data preserved
    const [[notes]] = await pool.query('SELECT COUNT(*) AS n FROM enquiry_notes n JOIN enquiries e ON e.id = n.enquiry_id WHERE e.public_id = ?', [e.loans2]);
    expect(Number(notes.n)).toBe(1); // notes kept
    const audit = await h.auditRows(pool, 'enquiry.soft_deleted', e.loans2);
    expect(audit[0].changes).toEqual({ business: 'loans', status: 'new' });
    expect((await h.as(app, s.super).get(`/enquiries/${e.loans2}`)).status).toBe(404);
    expect(ids(await h.as(app, s.super).get('/enquiries'))).not.toContain(e.loans2);
    expect((await h.as(app, s.super).delete(`/enquiries/${e.loans2}`)).status).toBe(404);
  });

  test('no restore or deleted-view API exists (AS6)', async () => {
    expect((await h.as(app, s.super).post(`/enquiries/${e.loans2}/restore`).send({})).status).toBe(404);
    expect((await h.as(app, s.super).patch(`/enquiries/${e.loans2}`).send({ statusCode: 'new' })).status).toBe(404);
    expect((await h.as(app, s.super).get('/enquiries?deleted=true')).status).toBe(400);
  });
});

describe('assignees API (AS14)', () => {
  test('returns only id and name of eligible active users for a granted company', async () => {
    const res = await h.as(app, s.loans).get('/assignees?business=loans');
    expect(res.status).toBe(200);
    for (const item of res.body.data) expect(Object.keys(item).sort()).toEqual(['id', 'name']);
    expect(res.body.data.map((x) => x.name)).toEqual(['Loans Admin', 'Loans Admin Two', 'Super One', 'Super Two']);
    expect(JSON.stringify(res.body)).not.toMatch(/@|argon2|role/);
  });

  test('company outside scope → empty; unassigned → super_admins only for super callers, empty for others', async () => {
    expect((await h.as(app, s.loans).get('/assignees?business=insurance')).body.data).toEqual([]);
    expect((await h.as(app, s.loans).get('/assignees?business=unassigned')).body.data).toEqual([]);
    expect((await h.as(app, s.loans).get('/assignees?business=no-such-co')).body.data).toEqual([]);
    const sup = await h.as(app, s.super).get('/assignees?business=unassigned');
    expect(sup.body.data.map((x) => x.name)).toEqual(['Super One', 'Super Two']);
  });

  test('viewer → 403; missing or invalid business → 400; unauthenticated → 401', async () => {
    expect((await h.as(app, s.viewer).get('/assignees?business=loans')).status).toBe(403);
    expect((await h.as(app, s.loans).get('/assignees')).status).toBe(400);
    expect((await h.as(app, s.loans).get('/assignees?business=Loans!')).status).toBe(400);
    expect((await h.request(app).get(`${h.ADMIN}/assignees?business=loans`)).status).toBe(401);
  });
});

describe('locking reads: MySQL 8 and TiDB compatibility', () => {
  const repo = require('../../src/modules/enquiries/repository');

  test('the locking read returns exactly the columns and values of the plain read', async () => {
    const assigned = await h.insertEnquiry(pool, { business: 'loans', name: 'Lock Shape', mobile: '9000000011' });
    await pool.query(
      `UPDATE enquiries SET assigned_admin_id = (SELECT id FROM admin_users WHERE public_id = ?),
              status_id = (SELECT id FROM enquiry_statuses WHERE code = 'in_progress') WHERE public_id = ?`,
      [u.loans.id, assigned],
    );
    await pool.query(
      "INSERT INTO sms_notifications (enquiry_id, trigger_type, status, status_reason) SELECT id, 'submission', 'failed', 'provider_error' FROM enquiries WHERE public_id = ?",
      [assigned],
    );
    const unassigned = await h.insertEnquiry(pool, { name: 'Lock Shape Unassigned', mobile: '9000000012' });
    for (const publicId of [assigned, unassigned]) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const plain = await repo.findByPublicId(conn, publicId);
        const locked = await repo.findByPublicId(conn, publicId, { forUpdate: true });
        await conn.rollback();
        expect(Object.keys(locked)).toEqual(Object.keys(plain));
        expect(locked).toEqual(plain);
      } finally {
        conn.release();
      }
    }
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      expect(await repo.findByPublicId(conn, e.deleted, { forUpdate: true })).toBeNull(); // soft-deleted excluded
      await conn.rollback();
    } finally {
      conn.release();
    }
  });

  // Stale read after a lock wait: another transaction changes the row and commits while the
  // request waits for the row lock. The request must decide on the committed values.
  const lockEnquiry = 'SELECT id FROM enquiries WHERE public_id = ? FOR UPDATE';

  test('PATCH status that waited for the row lock sees the committed status: a no-op, no audit row', async () => {
    const id = await h.insertEnquiry(pool, { business: 'loans', name: 'Race Status', mobile: '9000000013' });
    const res = await h.commitWhileRequestWaits(
      pool,
      {
        lockSql: lockEnquiry,
        lockParams: [id],
        writes: [["UPDATE enquiries SET status_id = (SELECT id FROM enquiry_statuses WHERE code = 'in_progress') WHERE public_id = ?", [id]]],
      },
      (p) => h.as(h.makeApp(p), s.loans).patch(`/enquiries/${id}`).send({ statusCode: 'in_progress' }),
    );
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('in_progress');
    expect(await h.auditRows(pool, 'enquiry.status_changed', id)).toHaveLength(0);
  });

  test('DELETE that waited for the row lock sees the committed soft delete: 404, nothing audited', async () => {
    const id = await h.insertEnquiry(pool, { business: 'loans', name: 'Race Delete', mobile: '9000000014' });
    const res = await h.commitWhileRequestWaits(
      pool,
      { lockSql: lockEnquiry, lockParams: [id], writes: [['UPDATE enquiries SET deleted_at = NOW(3) WHERE public_id = ?', [id]]] },
      (p) => h.as(h.makeApp(p), s.super).delete(`/enquiries/${id}`),
    );
    expect(res.status).toBe(404);
    expect(await h.auditRows(pool, 'enquiry.soft_deleted', id)).toHaveLength(0);
  });

  test('a note added after waiting for the row lock is refused once the enquiry was soft-deleted meanwhile', async () => {
    const id = await h.insertEnquiry(pool, { business: 'loans', name: 'Race Note', mobile: '9000000015' });
    const res = await h.commitWhileRequestWaits(
      pool,
      { lockSql: lockEnquiry, lockParams: [id], writes: [['UPDATE enquiries SET deleted_at = NOW(3) WHERE public_id = ?', [id]]] },
      (p) => h.as(h.makeApp(p), s.loans).post(`/enquiries/${id}/notes`).send({ note: 'Called back' }),
    );
    expect(res.status).toBe(404);
    const [[n]] = await pool.query('SELECT COUNT(*) AS n FROM enquiry_notes n JOIN enquiries e ON e.id = n.enquiry_id WHERE e.public_id = ?', [id]);
    expect(Number(n.n)).toBe(0);
  });
  // Assignee eligibility and business checks after a lock wait: a concurrent user or business
  // change commits while the request waits for that row's lock. The request must decide on the
  // committed state (TiDB plain reads would return the transaction's start snapshot).
  const lockUser = 'SELECT id FROM admin_users WHERE public_id = ? FOR UPDATE';
  const assigneeLockRead = /FROM admin_users u WHERE u\.id = \? FOR UPDATE$/;
  const assigneeOf = async (publicId) =>
    (await pool.query('SELECT assigned_admin_id AS a FROM enquiries WHERE public_id = ?', [publicId]))[0][0].a;

  test('assigning a user who was deactivated while the request waited → 409, nothing assigned or audited', async () => {
    const t = await h.createUser(pool, { email: 'race-assign-inactive@test.local', name: 'Race Inactive', role: 'admin', businesses: ['loans'] });
    const id = await h.insertEnquiry(pool, { business: 'loans', name: 'Race Assign One', mobile: '9000000016' });
    const res = await h.commitWhileRequestWaits(
      pool,
      { lockSql: lockUser, lockParams: [t.id], writes: [['UPDATE admin_users SET is_active = FALSE WHERE public_id = ?', [t.id]]], lockReadPattern: assigneeLockRead },
      (p) => h.as(h.makeApp(p), s.loans).patch(`/enquiries/${id}`).send({ assignedAdminId: t.id }),
    );
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ASSIGNEE_SCOPE_CONFLICT');
    expect(await assigneeOf(id)).toBeNull();
    expect(await h.auditRows(pool, 'enquiry.assigned', id)).toHaveLength(0);
  });

  test('assigning a user whose company access was removed while the request waited → 409', async () => {
    const t = await h.createUser(pool, { email: 'race-assign-grant@test.local', name: 'Race Grant', role: 'admin', businesses: ['loans'] });
    const id = await h.insertEnquiry(pool, { business: 'loans', name: 'Race Assign Two', mobile: '9000000017' });
    const res = await h.commitWhileRequestWaits(
      pool,
      {
        lockSql: lockUser,
        lockParams: [t.id],
        writes: [['DELETE FROM admin_business_access WHERE admin_id = (SELECT id FROM admin_users WHERE public_id = ?)', [t.id]]],
        lockReadPattern: assigneeLockRead,
      },
      (p) => h.as(h.makeApp(p), s.loans).patch(`/enquiries/${id}`).send({ assignedAdminId: t.id }),
    );
    expect(res.status).toBe(409);
    expect(await assigneeOf(id)).toBeNull();
  });

  test('re-classifying while the current assignee lost access to the target company meanwhile → 409, unchanged', async () => {
    const t = await h.createUser(pool, { email: 'race-classify@test.local', name: 'Race Classify', role: 'admin', businesses: ['loans', 'insurance'] });
    const id = await h.insertEnquiry(pool, { business: 'loans', name: 'Race Classify', mobile: '9000000018' });
    expect((await h.as(app, s.loans).patch(`/enquiries/${id}`).send({ assignedAdminId: t.id })).status).toBe(200);
    // Ids resolved first: a subquery on businesses inside the DELETE would take a shared lock on
    // the business row and block the request's business read before it reaches the assignee read.
    const [[ids]] = await pool.query(
      "SELECT (SELECT id FROM admin_users WHERE public_id = ?) AS admin_id, (SELECT id FROM businesses WHERE slug = 'insurance') AS business_id",
      [t.id],
    );
    const res = await h.commitWhileRequestWaits(
      pool,
      {
        lockSql: lockUser,
        lockParams: [t.id],
        writes: [['DELETE FROM admin_business_access WHERE admin_id = ? AND business_id = ?', [ids.admin_id, ids.business_id]]],
        lockReadPattern: assigneeLockRead,
      },
      (p) => h.as(h.makeApp(p), s.super).patch(`/enquiries/${id}`).send({ businessSlug: 'insurance' }),
    );
    expect(res.status).toBe(409);
    const [[row]] = await pool.query('SELECT b.slug FROM enquiries e JOIN businesses b ON b.id = e.business_id WHERE e.public_id = ?', [id]);
    expect(row.slug).toBe('loans');
    expect(await h.auditRows(pool, 'enquiry.classified', id)).toHaveLength(0);
  });

  test('classifying into a business deactivated while the request waited → 400 Unknown business, unchanged', async () => {
    await pool.query("INSERT INTO businesses (slug, name, sort_order, is_active) VALUES ('race-biz', 'Race Biz', 90, TRUE)");
    const id = await h.insertEnquiry(pool, { business: 'loans', name: 'Race Business', mobile: '9000000019' });
    const res = await h.commitWhileRequestWaits(
      pool,
      {
        lockSql: 'SELECT id FROM businesses WHERE slug = ? FOR UPDATE',
        lockParams: ['race-biz'],
        writes: [["UPDATE businesses SET is_active = FALSE WHERE slug = 'race-biz'"]],
        lockReadPattern: /FROM businesses WHERE slug = \? AND is_active = TRUE FOR UPDATE$/,
      },
      (p) => h.as(h.makeApp(p), s.super).patch(`/enquiries/${id}`).send({ businessSlug: 'race-biz' }),
    );
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'businessSlug', message: 'Unknown business' }]);
    expect(await h.auditRows(pool, 'enquiry.classified', id)).toHaveLength(0);
  });

  test('the locking eligibility check agrees with the assignee list for every user and company', async () => {
    const { isEligibleAssignee, listEligibleAssignees } = require('../../src/modules/admin-users/eligibility');
    const [users] = await pool.query('SELECT id, public_id FROM admin_users');
    const [businesses] = await pool.query('SELECT id FROM businesses');
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      for (const businessId of [null, ...businesses.map((b) => b.id)]) {
        const listed = new Set((await listEligibleAssignees(conn, businessId)).map((x) => x.id));
        for (const user of users) {
          expect([businessId, user.public_id, await isEligibleAssignee(conn, user.id, businessId)]).toEqual([businessId, user.public_id, listed.has(user.public_id)]);
        }
      }
      await conn.rollback();
    } finally {
      conn.release();
    }
  });
});
