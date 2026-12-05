'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Writable } = require('node:stream');
const h = require('./helpers');
const { exportEnquiriesSince } = require('../../src/migration/exportSince');
const { HEADER } = require('../../src/modules/enquiries/export');
const { run } = require('../../src/migration/cli');

let knex;
let pool;
let tmp;
const CUTOVER = new Date('2026-12-01T10:00:00.000Z');

function sink() {
  let text = '';
  const stream = new Writable({
    write(chunk, _e, cb) {
      text += chunk;
      cb();
    },
  });
  return { stream, text: () => text };
}

const lines = (csv) => csv.replace(/^﻿/, '').split('\r\n').filter(Boolean);

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'export-since-test-'));
  const rows = [
    { name: 'Before Cutover', mobile: '9000000010', business: 'loans', at: -1 },
    { name: 'At Cutover', mobile: '9000000011', business: 'insurance', at: 0 },
    { name: 'After Cutover', mobile: '9000000012', at: 5 },
    { name: '=Formula Person', mobile: '9000000013', business: 'loans', at: 6 },
    { name: 'Deleted After', mobile: '9000000014', business: 'loans', at: 7, deleted: true },
  ];
  for (const r of rows) {
    const id = await h.insertEnquiry(pool, { name: r.name, mobile: r.mobile, business: r.business, deleted: r.deleted });
    await pool.query('UPDATE enquiries SET created_at = ? WHERE public_id = ?', [new Date(CUTOVER.getTime() + r.at * 60_000), id]);
  }
  const [[after]] = await pool.query("SELECT id FROM enquiries WHERE full_name = 'After Cutover'");
  await pool.query("INSERT INTO sms_notifications (enquiry_id, trigger_type, status, status_reason) VALUES (?, 'submission', 'skipped', 'no_api_key')", [after.id]);
});

afterAll(async () => {
  fs.rmSync(tmp, { recursive: true, force: true });
  await pool.end();
  await knex.destroy();
});

beforeEach(() => pool.query("DELETE FROM audit_logs WHERE action = 'enquiry.rollback_exported'"));

describe('export-enquiries-since (rollback preparation, §10.3)', () => {
  test('exports non-deleted enquiries created at or after since, oldest first, with the AS12 columns', async () => {
    const out = sink();
    const result = await exportEnquiriesSince(pool, { since: CUTOVER, out: out.stream, batchSize: 2 });
    expect(result).toEqual({ since: CUTOVER.toISOString(), rowCount: 3, softDeletedNotExported: 1 });
    const text = out.text();
    expect(text.startsWith('﻿')).toBe(true);
    const [header, ...data] = lines(text);
    expect(header).toBe(HEADER.map((c) => `"${c}"`).join(','));
    expect(data).toHaveLength(3);
    expect(data[0]).toContain('"At Cutover"');
    expect(data[0]).toContain('"Insurance"');
    expect(data[1]).toContain('"After Cutover"');
    expect(data[1]).toContain('"Unassigned"');
    expect(data[1]).toContain('"skipped (no_api_key)"');
    expect(data[2]).toContain(`"'=Formula Person"`); // formula-injection protection
    expect(text).not.toContain('Before Cutover');
    expect(text).not.toContain('Deleted After');
  });

  test('audits counts only, before any data, and never customer data', async () => {
    await exportEnquiriesSince(pool, { since: CUTOVER, out: sink().stream });
    const rows = await h.auditRows(pool, 'enquiry.rollback_exported');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ admin_id: null, entity_id: null });
    expect(rows[0].changes).toEqual({ since: CUTOVER.toISOString(), rowCount: 3, softDeletedNotExported: 1 });
  });

  test('an empty window writes the header only', async () => {
    const out = sink();
    expect(await exportEnquiriesSince(pool, { since: new Date('2030-01-01T00:00:00Z'), out: out.stream })).toMatchObject({ rowCount: 0, softDeletedNotExported: 0 });
    expect(lines(out.text())).toHaveLength(1);
  });

  test('rejects an invalid since without touching the database', async () => {
    const noPool = { getConnection: jest.fn() };
    await expect(exportEnquiriesSince(noPool, { since: new Date('x'), out: sink().stream })).rejects.toMatchObject({ code: 'INVALID_SINCE' });
    await expect(exportEnquiriesSince(noPool, { since: '2026-01-01', out: sink().stream })).rejects.toMatchObject({ code: 'INVALID_SINCE' });
    expect(noPool.getConnection).not.toHaveBeenCalled();
  });

  test('a database failure rolls back and reports the code only', async () => {
    const rollback = jest.fn().mockRejectedValue(new Error('connection lost'));
    const failing = {
      query: (...a) => pool.query(...a),
      getConnection: async () => ({
        query: (sql) => {
          if (sql === 'ROLLBACK') return rollback();
          if (/COUNT/.test(sql)) return Promise.reject(Object.assign(new Error("value '9000000011' leaked"), { code: 'ER_QUERY_INTERRUPTED' }));
          return Promise.resolve([[]]);
        },
        release: jest.fn(),
      }),
    };
    const err = await exportEnquiriesSince(failing, { since: CUTOVER, out: sink().stream }).catch((e) => e);
    expect(err).toMatchObject({ code: 'EXPORT_FAILED', message: 'Database operation failed (ER_QUERY_INTERRUPTED)' });
    expect(rollback).toHaveBeenCalled();
  });

  describe('CLI', () => {
    const ctx = (extra = {}) => {
      const out = sink();
      const err = sink();
      return { out, err, ctx: { stdout: out.stream, stderr: err.stream, env: () => h.env, withPool: (_e, fn) => fn(pool), ...extra } };
    };

    test('writes an owner-only file and refuses to overwrite it', async () => {
      const file = path.join(tmp, 'rollback.csv');
      const a = ctx();
      expect(await run('export-since', ['--since', '2026-12-01T15:30:00+05:30', '--out', file], a.ctx)).toBe(0);
      expect(JSON.parse(a.out.text())).toEqual({ tool: 'export-enquiries-since', file, since: CUTOVER.toISOString(), rowCount: 3, softDeletedNotExported: 1 });
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(lines(fs.readFileSync(file, 'utf8'))).toHaveLength(4);
      expect(a.out.text()).not.toContain('Cutover'); // stdout has counts only

      const before = fs.readFileSync(file);
      const b = ctx();
      expect(await run('export-since', ['--since', '2026-12-01T10:00:00Z', '--out', file], b.ctx)).toBe(1);
      expect(b.err.text()).toBe('ERROR: EEXIST\n');
      expect(fs.readFileSync(file)).toEqual(before); // untouched
    });

    test('a failed export leaves no partial file', async () => {
      const file = path.join(tmp, 'partial.csv');
      const broken = { getConnection: () => Promise.reject(Object.assign(new Error('no connection'), { code: 'ECONNREFUSED' })) };
      const a = ctx({ withPool: (_e, fn) => fn(broken) });
      expect(await run('export-since', ['--since', '2026-12-01T10:00:00Z', '--out', file], a.ctx)).toBe(1);
      expect(a.err.text()).toBe('ERROR: ECONNREFUSED\n');
      expect(fs.existsSync(file)).toBe(false);
    });

    test('rejects a since without a zone', async () => {
      const a = ctx();
      expect(await run('export-since', ['--since', '2026-12-01T10:00:00', '--out', path.join(tmp, 'x.csv')], a.ctx)).toBe(1);
      expect(a.err.text()).toContain('INVALID_SINCE');
      expect(fs.existsSync(path.join(tmp, 'x.csv'))).toBe(false);
    });
  });
});
