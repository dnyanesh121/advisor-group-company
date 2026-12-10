'use strict';

const h = require('./helpers');
const { HEADER, fileName } = require('../../src/modules/enquiries/export');

let knex;
let pool;
let app;
const u = {};
const s = {};
const e = {};

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  app = h.makeApp(pool);
  u.super = await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  u.loans = await h.createUser(pool, { email: 'loans@test.local', name: 'Loans Admin', role: 'admin', businesses: ['loans'] });
  u.viewer = await h.createUser(pool, { email: 'viewer@test.local', name: 'Loans Viewer', role: 'viewer', businesses: ['loans'] });
  u.none = await h.createUser(pool, { email: 'none@test.local', name: 'No Grants', role: 'admin' });
  for (const k of ['super', 'loans', 'viewer', 'none']) s[k] = await h.login(pool, `${k}@test.local`);

  e.loans = await h.insertEnquiry(pool, { business: 'loans', name: 'Loan Seeker', mobile: '9000000001', subject: 'Home loan' });
  e.formula = await h.insertEnquiry(pool, {
    business: 'loans',
    name: '=HYPERLINK("http://evil.test","x")',
    mobile: '9000000002',
    subject: '+SUM(A1)',
    message: '-2+3\nsecond line, with "quotes"',
  });
  e.ins = await h.insertEnquiry(pool, { business: 'insurance', name: 'Policy Buyer', mobile: '9000000003' });
  e.unassigned = await h.insertEnquiry(pool, { name: 'General Visitor', mobile: '9000000004' });
  e.deleted = await h.insertEnquiry(pool, { business: 'loans', deleted: true, name: 'Deleted Row', mobile: '9000000005' });
  // Stable, distinct creation times for ordering checks.
  const order = [e.loans, e.formula, e.ins, e.unassigned, e.deleted];
  for (const [i, id] of order.entries()) {
    await pool.query('UPDATE enquiries SET created_at = ? WHERE public_id = ?', [new Date(Date.UTC(2026, 11, 1, 10, i)), id]);
  }
  const [[loanRow]] = await pool.query('SELECT id FROM enquiries WHERE public_id = ?', [e.loans]);
  await pool.query("INSERT INTO sms_notifications (enquiry_id, trigger_type, status, status_reason) VALUES (?, 'submission', 'failed', 'provider_error')", [loanRow.id]);
  const [[admin]] = await pool.query('SELECT id FROM admin_users WHERE public_id = ?', [u.loans.id]);
  await pool.query('UPDATE enquiries SET assigned_admin_id = ? WHERE id = ?', [admin.id, loanRow.id]);
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

const download = (session, query = '', target = app) => h.downloadExport(target, session, query);
const { parseCsv } = h;

const idsOf = (rows) => rows.slice(1).map((r) => r[0]).sort();

describe('CSV export GET /enquiries/export (§4.12, AS12)', () => {
  test('headers: CSV attachment, no-store, UTF-8 BOM, AS12 columns, CRLF', async () => {
    const res = await download(s.super);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="enquiries-all-\d{4}-\d{2}-\d{2}\.csv"$/);
    const buf = res.body;
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = buf.toString('utf8').slice(1);
    const rows = parseCsv(text);
    expect(rows[0]).toEqual(HEADER);
    expect(HEADER).toEqual(['Enquiry ID', 'Created At (UTC)', 'Business', 'Status', 'Name', 'Mobile', 'Email', 'Subject', 'Message', 'Assignee', 'Latest SMS Status']);
    expect(text.endsWith('\r\n')).toBe(true);
  });

  test('super_admin: every company and Unassigned, newest first; soft-deleted excluded', async () => {
    const rows = parseCsv((await download(s.super)).body.toString('utf8').slice(1));
    expect(rows.slice(1).map((r) => r[0])).toEqual([e.unassigned, e.ins, e.formula, e.loans]);
    expect(rows.map((r) => r[0])).not.toContain(e.deleted);
  });

  test('row values: UTC timestamp, business name or Unassigned, assignee name, latest SMS status', async () => {
    const rows = parseCsv((await download(s.super)).body.toString('utf8').slice(1));
    const byId = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]));
    expect(byId[e.loans]).toEqual([
      e.loans, '2026-12-01T10:00:00.000Z', 'Loans', 'new', 'Loan Seeker', '9000000001', 'visitor@example.com', 'Home loan', 'Please call me back.', 'Loans Admin', 'failed (provider_error)',
    ]);
    expect(byId[e.unassigned][2]).toBe('Unassigned');
    expect(byId[e.unassigned][10]).toBe('');
  });

  test('formula injection defence; quotes and newlines preserved inside quoted cells', async () => {
    const res = await download(s.super);
    const rows = parseCsv(res.body.toString('utf8').slice(1));
    const row = rows.find((r) => r[0] === e.formula);
    expect(row[4]).toBe(`'=HYPERLINK("http://evil.test","x")`);
    expect(row[7]).toBe("'+SUM(A1)");
    expect(row[8]).toBe(`'-2+3\nsecond line, with "quotes"`);
  });

  test('company admin: only granted companies, never Unassigned or other companies', async () => {
    const res = await download(s.loans);
    expect(idsOf(parseCsv(res.body.toString('utf8').slice(1)))).toEqual([e.loans, e.formula].sort());
    const un = await download(s.loans, '?business=unassigned');
    expect(parseCsv(un.body.toString('utf8').slice(1))).toHaveLength(1); // header only
  });

  test('a filter matching nothing → header only', async () => {
    const res = await download(s.super, '?q=no-such-text-anywhere');
    expect(parseCsv(res.body.toString('utf8').slice(1))).toEqual([HEADER]);
  });

  test('admin without grants: header only, still audited with rowCount 0', async () => {
    const res = await download(s.none);
    expect(res.status).toBe(200);
    expect(parseCsv(res.body.toString('utf8').slice(1))).toEqual([HEADER]);
    const audit = await h.auditRows(pool, 'enquiry.exported');
    expect(audit.at(-1).changes).toMatchObject({ rowCount: 0 });
  });

  test('same filters as the list: results match GET /enquiries exactly', async () => {
    const queries = ['?business=loans', '?status=new', '?q=Seeker', '?business=unassigned', '?sort=createdAt:asc', '?from=2026-12-01T10:01:00Z&to=2026-12-01T10:02:00Z'];
    const own = h.makeApp(pool); // own export budget (10 / hour / user)
    for (const q of queries) {
      const list = await h.as(own, s.super).get(`/enquiries${q}${q ? '&' : '?'}limit=100`);
      const res = await download(s.super, q, own);
      expect(res.status).toBe(200);
      const csv = parseCsv(res.body.toString('utf8').slice(1));
      expect(csv.slice(1).map((r) => r[0])).toEqual(list.body.data.map((x) => x.id));
    }
  });

  test('every export is audited: filters and row count only, never the search text or customer data', async () => {
    await download(s.loans, '?q=Seeker&status=new');
    const [[admin]] = await pool.query('SELECT id FROM admin_users WHERE public_id = ?', [u.loans.id]);
    const audit = (await h.auditRows(pool, 'enquiry.exported')).at(-1);
    expect(audit.admin_id).toBe(admin.id);
    expect(audit.changes).toEqual({ filters: { status: 'new', sort: 'createdAt:desc', search: true }, rowCount: 1 });
    expect(JSON.stringify(audit.changes)).not.toContain('Seeker');
  });

  test('viewer (no enquiries.export) → 403; invalid filters → 400; pagination params rejected', async () => {
    expect((await h.as(app, s.viewer).get('/enquiries/export')).status).toBe(403);
    expect((await h.as(app, s.super).get('/enquiries/export?status=bogus')).status).toBe(400);
    expect((await h.as(app, s.super).get('/enquiries/export?page=2')).status).toBe(400);
  });

  test('unauthenticated → 401', async () => {
    expect((await h.request(app).get(`${h.ADMIN}/enquiries/export`)).status).toBe(401);
  });

  test('large exports stream in batches with the correct row count', async () => {
    const [[b]] = await pool.query("SELECT id FROM businesses WHERE slug = 'web-digital'");
    const values = [];
    for (let i = 0; i < 1203; i += 1) values.push([require('node:crypto').randomUUID(), b.id, `Bulk ${i}`, '9111111111', `bulk${i}@example.com`, 'Bulk message']);
    await pool.query('INSERT INTO enquiries (public_id, business_id, full_name, mobile, email, message) VALUES ?', [values]);
    const fresh = h.makeApp(pool);
    const res = await download(s.super, '?business=web-digital', fresh);
    const rows = parseCsv(res.body.toString('utf8').slice(1));
    expect(rows).toHaveLength(1204);
    expect(new Set(rows.slice(1).map((r) => r[0])).size).toBe(1203);
    expect((await h.auditRows(pool, 'enquiry.exported')).at(-1).changes.rowCount).toBe(1203);
    // Ascending keyset pagination across batches: same rows, reverse order, no duplicates or gaps.
    const asc = parseCsv((await download(s.super, '?business=web-digital&sort=createdAt:asc', fresh)).body.toString('utf8').slice(1));
    expect(asc.slice(1).map((r) => r[0])).toEqual(rows.slice(1).map((r) => r[0]).reverse());
  });

  test('10 exports per hour per user (AS8); other users unaffected', async () => {
    const fresh = h.makeApp(pool);
    for (let i = 0; i < 10; i += 1) expect((await download(s.loans, '', fresh)).status).toBe(200);
    const res = await h.as(fresh, s.loans).get('/enquiries/export');
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ success: false, message: 'Export limit reached. Please try again later.' });
    expect((await download(s.super, '', fresh)).status).toBe(200);
  });

  test('a database error before streaming → generic 500, no partial file', async () => {
    const broken = Object.create(pool);
    broken.getConnection = async () => {
      const conn = await pool.getConnection();
      const query = conn.query.bind(conn);
      conn.query = (sql, p) => (/^SELECT COUNT/.test(sql.trim()) ? Promise.reject(Object.assign(new Error('x'), { code: 'ER_FAKE' })) : query(sql, p));
      return conn;
    };
    const res = await h.as(h.makeApp(broken), s.super).get('/enquiries/export');
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ success: false, message: 'Internal server error' });
  });

  test('a database error mid-stream aborts the download and is logged', async () => {
    const errors = [];
    const logger = { info() {}, warn() {}, error: (o, m) => errors.push([o, m]), child() { return this; } };
    const broken = Object.create(pool);
    broken.getConnection = async () => {
      const conn = await pool.getConnection();
      const query = conn.query.bind(conn);
      conn.query = (sql, p) => (/ORDER BY/.test(sql) ? Promise.reject(Object.assign(new Error('x'), { code: 'ER_FAKE' })) : query(sql, p));
      return conn;
    };
    const target = h.makeApp(broken, { logger });
    await expect(download(s.super, '', target)).rejects.toThrow();
    expect(errors.some(([o, m]) => m === 'csv export failed mid-stream' && o.code === 'ER_FAKE')).toBe(true);
  });

  test('the export connection runs only SELECTs in one consistent snapshot; a row committed mid-export is neither counted nor streamed', async () => {
    // Records every statement per pooled connection; the export's is the one that starts the snapshot.
    const connections = [];
    let injected = null;
    const spy = Object.create(pool);
    spy.getConnection = async () => {
      const conn = await pool.getConnection();
      const statements = [];
      connections.push(statements);
      const query = conn.query.bind(conn);
      conn.query = async (sql, p) => {
        const text = String(sql && sql.sql ? sql.sql : sql).trim();
        statements.push(text);
        const result = await query(sql, p);
        // Commit a matching row from another connection after the count, before the rows are read.
        if (!injected && /^SELECT COUNT/.test(text)) {
          injected = await h.insertEnquiry(pool, { business: 'loans', name: 'Inserted During Export', mobile: '9000000099' });
        }
        return result;
      };
      return conn;
    };
    const res = await download(s.super, '?business=loans', h.makeApp(spy));
    expect(res.status).toBe(200);

    const exportStatements = connections.find((st) => st[0] && st[0].startsWith('START TRANSACTION'));
    expect(exportStatements[0]).toBe('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    expect(exportStatements.at(-1)).toBe('COMMIT');
    const body = exportStatements.slice(1, -1);
    expect(body.length).toBeGreaterThanOrEqual(2); // the count and at least one batch
    for (const sql of body) {
      expect(sql).toMatch(/^SELECT\b/);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|FOR SHARE|LOCK IN SHARE MODE)\b/i);
    }

    // Snapshot: the injected row is committed but absent, and the audited count equals the rows sent.
    expect(injected).not.toBeNull();
    const rows = parseCsv(res.body.toString('utf8').slice(1)).slice(1);
    expect(rows.map((r) => r[0])).not.toContain(injected);
    expect((await h.auditRows(pool, 'enquiry.exported')).at(-1).changes.rowCount).toBe(rows.length);
    const after = parseCsv((await download(s.super, '?business=loans', h.makeApp(pool))).body.toString('utf8').slice(1)).slice(1);
    expect(after.map((r) => r[0])).toContain(injected);
    expect(after).toHaveLength(rows.length + 1);
  });

  test('file name never contains customer data', () => {
    const at = new Date('2026-12-04T09:00:00Z');
    expect(fileName({ business: 'loans' }, at)).toBe('enquiries-loans-2026-12-04.csv');
    expect(fileName({}, at)).toBe('enquiries-all-2026-12-04.csv');
  });
});
