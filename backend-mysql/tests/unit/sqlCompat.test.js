'use strict';

// SQL that must run on both MySQL 8 and TiDB (production: TiDB v8.5.3).
// - `FOR UPDATE OF <alias>`: TiDB before v8.5.6 reads the alias as a table name.
// - `START TRANSACTION … READ ONLY`: TiDB rejects it (syntax error, or a refused noop).
// - A locking read over joins needs UPDATE on every joined table on MySQL and locks lookup rows.

const fs = require('node:fs');
const path = require('node:path');
const repo = require('../../src/modules/enquiries/repository');
const adminUsers = require('../../src/modules/admin-users/service');
const enquiries = require('../../src/modules/enquiries/service');

const SRC = path.join(__dirname, '..', '..', 'src');

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return sourceFiles(p);
    return d.name.endsWith('.js') ? [p] : [];
  });
}

/** Source without comments (block comments and whole-line // comments), so explanations may name the forms. */
function codeOnly(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
}

/** A fake pool whose single connection records every statement and answers from `replies`. */
function fakePool(replies) {
  const sql = [];
  const conn = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (text) => {
      sql.push(String(text).replace(/\s+/g, ' ').trim());
      return replies.length ? replies.shift() : [[]];
    },
  };
  return { sql, pool: { getConnection: async () => conn, query: conn.query } };
}

describe('TiDB/MySQL-incompatible SQL is absent from application code', () => {
  const files = sourceFiles(SRC);

  test.each([
    ['FOR UPDATE OF (alias locking clause)', /FOR\s+UPDATE\s+OF\b/i],
    ['READ ONLY transaction characteristic', /\bREAD\s+ONLY\b/i],
  ])('no %s anywhere under src/', (_label, pattern) => {
    expect(files.length).toBeGreaterThan(20);
    const hits = files.filter((f) => pattern.test(codeOnly(fs.readFileSync(f, 'utf8')))).map((f) => path.relative(SRC, f));
    expect(hits).toEqual([]);
  });
});

describe('locking reads lock a single table (no joins) with a plain FOR UPDATE', () => {
  test('enquiries: findByPublicId(forUpdate) vs the plain read', async () => {
    const db = { query: jest.fn().mockResolvedValue([[]]) };
    await repo.findByPublicId(db, 'p1', { forUpdate: true });
    await repo.findByPublicId(db, 'p1');
    const [locked, plain] = db.query.mock.calls.map(([s]) => s.replace(/\s+/g, ' ').trim());
    expect(locked).toMatch(/ FROM enquiries e WHERE e\.public_id = \? AND e\.deleted_at IS NULL FOR UPDATE$/);
    expect(locked).not.toMatch(/\bJOIN\b/);
    for (const alias of ['business_slug', 'business_name', 'status_code', 'assignee_public_id', 'assignee_name', 'latest_sms_status', 'latest_sms_reason']) {
      expect(locked).toContain(` AS ${alias}`);
      expect(plain).toContain(` AS ${alias}`);
    }
    expect(plain).toMatch(/\bJOIN enquiry_statuses s\b/);
    expect(plain).not.toMatch(/FOR UPDATE/);
    expect(db.query.mock.calls.every(([, params]) => params[0] === 'p1')).toBe(true);
  });

  test('admin users: the locking read in updateUser and setGrants has role_code from a subquery', async () => {
    for (const call of [
      (pool) => adminUsers.updateUser(pool, { ctx: {}, actorPublicId: 'a', publicId: 'u1', changes: { name: 'X' } }),
      (pool) => adminUsers.setGrants(pool, { ctx: {}, publicId: 'u1', businesses: [] }),
    ]) {
      const { sql, pool } = fakePool([[[]]]); // no such user: findUser throws 404 after the locking read
      await expect(call(pool)).rejects.toMatchObject({ status: 404 });
      expect(sql[0]).toMatch(/\(SELECT r\.code FROM roles r WHERE r\.id = u\.role_id\) AS role_code FROM admin_users u WHERE u\.public_id = \? FOR UPDATE$/);
      expect(sql[0]).not.toMatch(/\bJOIN\b/);
    }
  });

  test('the response re-reads after a change are locking reads (current values on TiDB, not the start snapshot)', async () => {
    const enquiry = { id: 7, public_id: 'p1', business_id: 1, status_code: 'new', assigned_admin_id: null, created_at: new Date(), updated_at: new Date() };
    const e = fakePool([[[enquiry]], [[enquiry]]]); // the locked enquiry, then the re-read; no change requested
    await enquiries.updateEnquiry(e.pool, { ctx: {}, scope: { all: true, businessIds: [] }, publicId: 'p1', changes: {} });
    expect(e.sql).toHaveLength(2);
    for (const s of e.sql) expect(s).toMatch(/ FROM enquiries e WHERE e\.public_id = \? AND e\.deleted_at IS NULL FOR UPDATE$/);

    const user = { id: 3, public_id: 'u1', full_name: 'Same', role_code: 'admin', is_active: 1, password_changed_at: new Date() };
    const u = fakePool([[[user]], [[user]], [[{ slug: 'loans' }]]]); // the locked user, the re-read, its grants
    const out = await adminUsers.updateUser(u.pool, { ctx: {}, actorPublicId: 'a', publicId: 'u1', changes: { name: 'Same' } });
    expect(out).toMatchObject({ id: 'u1', businesses: ['loans'] });
    expect(u.sql).toHaveLength(3);
    expect(u.sql[1]).toBe(u.sql[0]);
    expect(u.sql[2]).toMatch(/ FROM admin_business_access g WHERE g\.admin_id = \? ORDER BY .* FOR UPDATE$/);
    expect(u.sql[2]).not.toMatch(/\bJOIN\b/);
  });

  test('SMS retry: the attempts are read with FOR UPDATE inside the enquiry-locked transaction', async () => {
    const row = { id: 7, business_id: 1, mobile: '9000000001' };
    const { sql, pool } = fakePool([[[row]], [[]]]); // the locked enquiry, then no attempts
    await expect(
      enquiries.requestSmsRetry(pool, { ctx: {}, scope: { all: true, businessIds: [] }, publicId: 'p1', smsEnabled: true }),
    ).rejects.toMatchObject({ code: 'SMS_RETRY_NOT_ALLOWED' });
    expect(sql[0]).toMatch(/ FROM enquiries e WHERE e\.public_id = \? AND e\.deleted_at IS NULL FOR UPDATE$/);
    expect(sql[1]).toBe('SELECT id, status, status_reason FROM sms_notifications WHERE enquiry_id = ? ORDER BY id DESC FOR UPDATE');
  });
});
