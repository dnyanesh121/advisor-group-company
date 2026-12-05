'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Writable } = require('node:stream');
const h = require('./helpers');
const { runMigration, upsertBatch, loadReference } = require('../../src/migration/migrate');
const { createSyntheticSource, generateSyntheticRecords } = require('../../src/migration/source');
const { parseDecisions } = require('../../src/migration/decisions');
const { run } = require('../../src/migration/cli');
const { MigrationError } = require('../../src/migration/errors');
const { RUN_LOCK, WATERMARK_OVERLAP_MS } = require('../../src/migration/constants');

let knex;
let pool;
let businesses;
let tmp;

const ID = (n) => `ab${n.toString(16).padStart(22, '0')}`;
const T0 = new Date('2025-06-01T08:00:00.000Z');
const at = (min) => new Date(T0.getTime() + min * 60_000);
const doc = (n, over = {}) => ({
  _id: ID(n),
  name: `Synthetic Person ${n}`,
  mobile: String(9100000000 + n),
  email: `synthetic.${n}@example.test`,
  interest: 'Loans',
  message: `Synthetic message ${n}`,
  createdAt: at(n),
  updatedAt: at(n),
  __v: 0,
  ...over,
});

async function count(sql = 'SELECT COUNT(*) AS n FROM enquiries') {
  const [[{ n }]] = await pool.query(sql);
  return Number(n);
}

/** The report must never contain any customer value from the source records. */
function expectNoPii(report, docs) {
  const text = JSON.stringify(report);
  for (const d of docs) {
    for (const f of ['name', 'mobile', 'email', 'subject', 'message']) {
      if (typeof d[f] === 'string' && d[f].trim().length >= 4) expect({ field: f, leaked: text.includes(d[f].trim()) }).toEqual({ field: f, leaked: false });
    }
  }
  expect(text).not.toMatch(/example\.test|Synthetic (Person|message)/);
}

function capture() {
  let text = '';
  return {
    stream: new Writable({
      write(chunk, _e, cb) {
        text += chunk;
        cb();
      },
    }),
    text: () => text,
  };
}

function cliContext(extra = {}) {
  const out = capture();
  const err = capture();
  return {
    out,
    err,
    ctx: { stdout: out.stream, stderr: err.stream, env: () => h.env, withPool: (_env, fn) => fn(pool), ...extra },
  };
}

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  ({ businesses } = await loadReference(pool));
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-test-'));
});

afterAll(async () => {
  fs.rmSync(tmp, { recursive: true, force: true });
  await pool.end();
  await knex.destroy();
});

beforeEach(async () => {
  await pool.query('DELETE FROM enquiry_notes');
  await pool.query('DELETE FROM sms_notifications');
  await pool.query('DELETE FROM enquiries');
  await pool.query('DELETE FROM audit_logs');
});

describe('full synthetic load (1,203 records, batches of 500)', () => {
  const records = generateSyntheticRecords({ count: 1203, seed: 42 });

  test('dry run validates and classifies but writes nothing', async () => {
    const source = createSyntheticSource(records);
    const report = await runMigration({ pool, source });
    expect(report.mode).toBe('dry-run');
    expect(report.status).toBe('ready');
    expect(report.batchSize).toBe(500);
    expect(source.reads).toBe(1);
    expect(report.totals).toMatchObject({ source: 1203, valid: 1203, failed: 0, excluded: 0, inserted: 1203, updated: 0, unchanged: 0 });
    expect(report.reconciliation).toMatchObject({ source: 1203, loaded: 1203, unexplained: 0, reconciled: true, verified: null });
    expect(report.reconciliation.byBusiness.every((b) => b.actual === null)).toBe(true);
    expect(report.nextSince).toBeNull();
    expect(report.limits.provisional).toBe(true);
    expect(await count()).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM audit_logs')).toBe(0);
    expectNoPii(report, records);
  });

  test('write run loads every record (status new, no SMS), reconciles, and sets the watermark', async () => {
    const startedAt = new Date('2026-12-05T12:00:00.000Z');
    let calls = 0;
    const now = () => (calls++ === 0 ? startedAt : new Date());
    const source = createSyntheticSource(records);
    const report = await runMigration({ pool, source, dryRun: false, now });
    expect(report.status).toBe('completed');
    expect(source.reads).toBe(2); // validation pass + write pass
    expect(report.totals).toMatchObject({ source: 1203, valid: 1203, inserted: 1203, updated: 0, unchanged: 0 });
    expect(report.nextSince).toBe(new Date(startedAt.getTime() - WATERMARK_OVERLAP_MS).toISOString());
    const rec = report.reconciliation;
    expect(rec.reconciled).toBe(true);
    expect(rec.verified).toEqual({ checked: 1203, matched: 1203, missing: [], mismatched: [] });
    expect(rec.legacyRowsInMysql).toBe(1203);
    expect(rec.legacyRowsNotInSource).toBe(0);
    expect(rec.byBusiness.reduce((a, b) => a + b.actual, 0)).toBe(1203);
    expect(rec.byBusiness.find((b) => b.business === 'unassigned').actual).toBeGreaterThan(0);
    expect(rec.createdAt.actual).toEqual(rec.createdAt.expected);
    expectNoPii(report, records);

    expect(await count()).toBe(1203);
    expect(await count("SELECT COUNT(*) AS n FROM enquiries e JOIN enquiry_statuses s ON s.id = e.status_id WHERE s.code <> 'new'")).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM sms_notifications')).toBe(0);
    expect(await count('SELECT COUNT(DISTINCT public_id) AS n FROM enquiries')).toBe(1203);

    // Spot-check one record field by field.
    const d = records[17];
    const [[row]] = await pool.query(
      'SELECT e.*, b.name AS business FROM enquiries e LEFT JOIN businesses b ON b.id = e.business_id WHERE legacy_mongo_id = ?',
      [d._id],
    );
    expect(row).toMatchObject({ full_name: d.name, mobile: d.mobile, email: d.email || null, message: d.message || null, subject: d.subject || null });
    expect(row.business).toBe(d.interest ? d.interest : null);
    expect(row.created_at.getTime()).toBe(d.createdAt.getTime());
    expect(row.updated_at.getTime()).toBe(d.updatedAt.getTime());
    expect(row.assigned_admin_id).toBeNull();
    expect(row.deleted_at).toBeNull();
  });
});

describe('idempotent upsert on legacy_mongo_id', () => {
  const base = [doc(1), doc(2), doc(3, { interest: '' })];

  test('re-running changes nothing; changed source columns are updated, admin work is preserved', async () => {
    await runMigration({ pool, source: createSyntheticSource(base), dryRun: false });
    const [before] = await pool.query('SELECT legacy_mongo_id, public_id, id FROM enquiries ORDER BY legacy_mongo_id');

    const again = await runMigration({ pool, source: createSyntheticSource(base), dryRun: false });
    expect(again.totals).toMatchObject({ inserted: 0, updated: 0, unchanged: 3 });
    expect(again.status).toBe('completed');
    const [after] = await pool.query('SELECT legacy_mongo_id, public_id, id FROM enquiries ORDER BY legacy_mongo_id');
    expect(after).toEqual(before);

    // Admin work on a migrated row.
    const admin = await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
    const [[{ id: adminId }]] = await pool.query('SELECT id FROM admin_users WHERE public_id = ?', [admin.id]);
    await pool.query(
      "UPDATE enquiries SET status_id = (SELECT id FROM enquiry_statuses WHERE code = 'closed'), assigned_admin_id = ?, deleted_at = NOW(3) WHERE legacy_mongo_id = ?",
      [adminId, ID(2)],
    );
    await pool.query("INSERT INTO enquiry_notes (enquiry_id, admin_id, note) SELECT id, ?, 'note' FROM enquiries WHERE legacy_mongo_id = ?", [adminId, ID(2)]);

    const changed = [doc(1), doc(2, { message: 'Edited synthetic text', interest: 'Insurance', updatedAt: at(500) }), doc(3, { interest: '' })];
    const dry = await runMigration({ pool, source: createSyntheticSource(changed) });
    expect(dry.totals).toMatchObject({ inserted: 0, updated: 1, unchanged: 2 });

    const third = await runMigration({ pool, source: createSyntheticSource(changed), dryRun: false });
    expect(third.totals).toMatchObject({ inserted: 0, updated: 1, unchanged: 2 });
    expect(third.status).toBe('completed');
    const [[row]] = await pool.query(
      `SELECT e.public_id, e.message, e.assigned_admin_id, e.deleted_at, s.code, b.slug,
              (SELECT COUNT(*) FROM enquiry_notes n WHERE n.enquiry_id = e.id) AS notes
       FROM enquiries e JOIN enquiry_statuses s ON s.id = e.status_id LEFT JOIN businesses b ON b.id = e.business_id
       WHERE legacy_mongo_id = ?`,
      [ID(2)],
    );
    expect(row.public_id).toBe(before.find((r) => r.legacy_mongo_id === ID(2)).public_id);
    expect(row.message).toBe('Edited synthetic text');
    expect(row.slug).toBe('insurance');
    expect(row.code).toBe('closed');
    expect(row.assigned_admin_id).toBe(adminId);
    expect(row.deleted_at).not.toBeNull();
    expect(Number(row.notes)).toBe(1);
  });

  test('API-created enquiries (no legacy id) are never touched or counted', async () => {
    await h.insertEnquiry(pool, { business: 'loans', name: 'Website Visitor', mobile: '9555500001' });
    const report = await runMigration({ pool, source: createSyntheticSource(base), dryRun: false });
    expect(report.status).toBe('completed');
    expect(report.reconciliation.legacyRowsInMysql).toBe(3);
    expect(await count()).toBe(4);
    expect(await count('SELECT COUNT(*) AS n FROM enquiries WHERE legacy_mongo_id IS NULL')).toBe(1);
  });

  test('upsertBatch classifies insert / update / unchanged inside one transaction', async () => {
    const { newStatusId } = await loadReference(pool);
    const row = (n, over = {}) => ({
      legacy_mongo_id: ID(n),
      business_id: null,
      full_name: `Synthetic Person ${n}`,
      mobile: '9100000001',
      email: null,
      subject: null,
      message: null,
      created_at: at(n),
      updated_at: at(n),
      ...over,
    });
    expect(await upsertBatch(pool, [row(1), row(2)], newStatusId)).toEqual({ inserted: 2, updated: 0, unchanged: 0 });
    expect(await upsertBatch(pool, [row(1), row(2, { subject: 'New' }), row(3)], newStatusId)).toEqual({ inserted: 1, updated: 1, unchanged: 1 });
  });
});

describe('--since and the watermark', () => {
  test('a delta run reads only records changed at or after --since (inclusive) and reconciles that window', async () => {
    const docs = [1, 2, 3, 4, 5].map((n) => doc(n));
    const first = await runMigration({ pool, source: createSyntheticSource(docs.slice(0, 3)), dryRun: false });
    expect(first.status).toBe('completed');

    const delta = await runMigration({ pool, source: createSyntheticSource(docs), since: at(3), dryRun: false });
    expect(delta.since).toBe(at(3).toISOString());
    expect(delta.totals).toMatchObject({ source: 3, inserted: 2, unchanged: 1 });
    expect(delta.maxChangedAt).toBe(at(5).toISOString());
    expect(delta.reconciliation).toMatchObject({ source: 3, loaded: 3, reconciled: true, legacyRowsInMysql: null, legacyRowsNotInSource: null });
    expect(delta.status).toBe('completed');
    expect(await count()).toBe(5);
  });

  test('an updated legacy record falls in the window through updatedAt', async () => {
    await runMigration({ pool, source: createSyntheticSource([doc(1), doc(2)]), dryRun: false });
    const report = await runMigration({
      pool,
      source: createSyntheticSource([doc(1), doc(2, { subject: 'Changed later', updatedAt: at(90) })]),
      since: at(60),
      dryRun: false,
    });
    expect(report.totals).toMatchObject({ source: 1, updated: 1 });
  });

  test('records without a valid timestamp are never skipped by the window: they are reported', async () => {
    const report = await runMigration({ pool, source: createSyntheticSource([doc(1), doc(2, { createdAt: null, updatedAt: null })]), since: at(30) });
    expect(report.totals.source).toBe(1);
    expect(report.failedRecords).toEqual([{ legacyId: ID(2), position: 1, problems: [{ field: 'createdAt', code: 'invalid' }] }]);
  });

  test('rejects an invalid since and batch size', async () => {
    const source = createSyntheticSource([]);
    await expect(runMigration({ pool, source, since: new Date('x') })).rejects.toMatchObject({ code: 'INVALID_SINCE' });
    await expect(runMigration({ pool, source, since: '2026-01-01' })).rejects.toMatchObject({ code: 'INVALID_SINCE' });
    await expect(runMigration({ pool, source, batchSize: 501 })).rejects.toMatchObject({ code: 'INVALID_BATCH_SIZE' });
    await expect(runMigration({ pool, source, batchSize: 1.5 })).rejects.toMatchObject({ code: 'INVALID_BATCH_SIZE' });
    await expect(runMigration({ pool, source: {} })).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
  });
});

describe('failed records, masked report and duplicates (AS1, AS13)', () => {
  const bad = [
    doc(1), // valid
    doc(2, { mobile: '910000000' }),
    doc(3, { name: '   ' }),
    doc(4, { name: 'Synthetic\u0007Bell' }),
    doc(5, { interest: 'Gold' }),
    doc(6, { interest: 'Gold ' }),
    doc(7, { interest: 'loans' }),
    doc(8, { email: 'synthetic-at-example.test' }),
    doc(9, { name: `Synthetic ${'N'.repeat(95)}` }),
    doc(10, { subject: 'S'.repeat(151) }),
    doc(11, { message: 'Synthetic message '.repeat(112) }),
    doc(12, { createdAt: new Date('invalid'), updatedAt: undefined }),
    { ...doc(13), _id: 'SYNTHETIC-BAD-ID' },
    doc(14, { subject: 12345 }),
    doc(15), // duplicate legacy id below
    doc(15, { message: 'Second copy' }),
    doc(16, { message: 'Same text twice' }),
    doc(17, { _id: ID(17), name: 'synthetic person 16', mobile: String(9100000000 + 16), message: 'Same text twice' }),
  ];

  test('dry run lists every problem with field and code only; oversized and unknown interests have their own sections', async () => {
    const report = await runMigration({ pool, source: createSyntheticSource(bad) });
    expect(report.status).toBe('blocked');
    const byId = Object.fromEntries(report.failedRecords.map((f) => [f.legacyId, f.problems.map((p) => `${p.field}:${p.code}`)]));
    expect(byId).toEqual({
      [ID(2)]: ['mobile:invalid'],
      [ID(3)]: ['name:missing'],
      [ID(4)]: ['name:control_chars'],
      [ID(5)]: ['interest:unknown'],
      [ID(6)]: ['interest:unknown'],
      [ID(7)]: ['interest:unknown'],
      [ID(8)]: ['email:invalid'],
      [ID(9)]: ['name:too_long'],
      [ID(10)]: ['subject:too_long'],
      [ID(11)]: ['message:too_long'],
      [ID(12)]: ['createdAt:invalid'],
      null: ['_id:invalid_id'],
      [ID(14)]: ['subject:not_text'],
    });
    expect(report.oversized.map(({ legacyId, field, length, limit, provisional }) => ({ legacyId, field, length, limit, provisional }))).toEqual([
      { legacyId: ID(9), field: 'name', length: 105, limit: 100, provisional: true },
      { legacyId: ID(10), field: 'subject', length: 151, limit: 150, provisional: true },
      { legacyId: ID(11), field: 'message', length: 2015, limit: 2000, provisional: true },
    ]);
    // "Gold" and "Gold " group together (trimmed); "loans" is a different unknown value.
    expect(report.unknownInterests.map((u) => u.count).sort()).toEqual([1, 2]);
    expect(report.duplicates.legacyIds).toEqual([ID(15)]);
    expect(report.totals.duplicateOccurrences).toBe(1);
    expect(report.duplicates.probable).toEqual([{ legacyIds: [ID(16), ID(17)] }]);
    expect(report.totals).toMatchObject({ source: 18, valid: 4, failed: 13 });
    expect(report.reconciliation).toMatchObject({ source: 18, loaded: 4, failed: 13, duplicateOccurrences: 1, unexplained: 0, reconciled: false });
    expectNoPii(report, bad);
    expect(JSON.stringify(report)).not.toMatch(/Gold|SYNTHETIC-BAD-ID|Bell/);
  });

  test('a write run with any unresolved record writes nothing at all', async () => {
    const source = createSyntheticSource(bad);
    const report = await runMigration({ pool, source, dryRun: false });
    expect(report.status).toBe('blocked');
    expect(report.notes[0]).toMatch(/Nothing was written/);
    expect(report.reconciliation).toBeNull();
    expect(report.nextSince).toBeNull();
    expect(source.reads).toBe(1);
    expect(await count()).toBe(0);
  });

  test('legacy values at exactly the provisional limits load unchanged', async () => {
    const edge = [doc(1, { name: 'N'.repeat(100), subject: 'S'.repeat(150), message: '😀'.repeat(2000) })];
    const report = await runMigration({ pool, source: createSyntheticSource(edge), dryRun: false });
    expect(report.status).toBe('completed');
    const [[row]] = await pool.query('SELECT CHAR_LENGTH(full_name) AS n, CHAR_LENGTH(subject) AS s, CHAR_LENGTH(message) AS m FROM enquiries');
    expect([Number(row.n), Number(row.s), Number(row.m)]).toEqual([100, 150, 2000]);
  });

  test('trimming and blank → NULL are applied and reported', async () => {
    const docs = [doc(1, { name: '  Synthetic Padded  ', email: '   ', subject: '' })];
    const report = await runMigration({ pool, source: createSyntheticSource(docs), dryRun: false });
    expect(report.normalization).toEqual({ trimmed: { name: 1 }, blankToNull: { email: 1 } });
    const [[row]] = await pool.query('SELECT full_name, email, subject FROM enquiries');
    expect(row).toEqual({ full_name: 'Synthetic Padded', email: null, subject: null });
  });
});

describe('decisions resolve failed records explicitly', () => {
  const docs = [doc(1), doc(2, { interest: 'Gold' }), doc(3, { interest: 'Gold' }), doc(4, { message: 'x'.repeat(2001) }), doc(5, { mobile: '1', interest: 'Gold' })];

  test('keep_unassigned, map_business and exclude; insufficient decisions keep the load blocked', async () => {
    const decide = (list) => parseDecisions({ version: 1, decisions: list }, businesses);
    const partial = decide([
      { legacyId: ID(2), action: 'keep_unassigned' },
      { legacyId: ID(3), action: 'map_business', business: 'real-estate' },
      { legacyId: ID(4), action: 'exclude', reference: 'synthetic-ticket' },
      { legacyId: ID(5), action: 'keep_unassigned' },
      { legacyId: ID(1), action: 'keep_unassigned' },
      { legacyId: ID(99), action: 'exclude' },
    ]);
    const blocked = await runMigration({ pool, source: createSyntheticSource(docs), decisions: partial, dryRun: false });
    expect(blocked.status).toBe('blocked');
    expect(blocked.decisions).toEqual({ supplied: 6, applied: 3, notNeeded: [ID(1)], insufficient: [ID(5)], unused: [ID(99)] });
    expect(blocked.failedRecords.map((f) => f.legacyId)).toEqual([ID(5)]);
    expect(await count()).toBe(0);

    const full = decide([
      { legacyId: ID(2), action: 'keep_unassigned' },
      { legacyId: ID(3), action: 'map_business', business: 'real-estate' },
      { legacyId: ID(4), action: 'exclude' },
      { legacyId: ID(5), action: 'exclude' },
    ]);
    const report = await runMigration({ pool, source: createSyntheticSource(docs), decisions: full, dryRun: false, batchSize: 1 });
    expect(report.status).toBe('completed');
    expect(report.totals).toMatchObject({ source: 5, valid: 3, excluded: 2, failed: 0, inserted: 3 });
    expect(report.reconciliation).toMatchObject({ source: 5, loaded: 3, excluded: 2, unexplained: 0, reconciled: true });
    const [rows] = await pool.query('SELECT e.legacy_mongo_id AS id, b.slug FROM enquiries e LEFT JOIN businesses b ON b.id = e.business_id ORDER BY e.legacy_mongo_id');
    expect(rows).toEqual([
      { id: ID(1), slug: 'loans' },
      { id: ID(2), slug: null },
      { id: ID(3), slug: 'real-estate' },
    ]);
  });

  test('a previously loaded record that is now excluded makes a full run unreconciled', async () => {
    await runMigration({ pool, source: createSyntheticSource([doc(1), doc(2)]), dryRun: false });
    const decisions = parseDecisions({ version: 1, decisions: [{ legacyId: ID(2), action: 'exclude' }] }, businesses);
    const report = await runMigration({ pool, source: createSyntheticSource([doc(1), doc(2)]), decisions, dryRun: false });
    expect(report.status).toBe('not_reconciled');
    expect(report.reconciliation).toMatchObject({ legacyRowsInMysql: 2, legacyRowsNotInSource: 1, reconciled: false });
    expect(report.nextSince).toBeNull();
  });
});

describe('run safety', () => {
  test('only one writing run at a time (named lock); dry runs do not need it', async () => {
    const holder = await pool.getConnection();
    try {
      await holder.query('SELECT GET_LOCK(?, 0)', [RUN_LOCK]);
      const source = createSyntheticSource([doc(1)]);
      const close = jest.spyOn(source, 'close');
      await expect(runMigration({ pool, source, dryRun: false })).rejects.toMatchObject({ code: 'RUN_IN_PROGRESS' });
      expect(close).toHaveBeenCalled();
      expect((await runMigration({ pool, source: createSyntheticSource([doc(1)]) })).status).toBe('ready');
    } finally {
      await holder.query('SELECT RELEASE_LOCK(?)', [RUN_LOCK]);
      holder.release();
    }
    expect((await runMigration({ pool, source: createSyntheticSource([doc(1)]), dryRun: false })).status).toBe('completed');
  });

  test('a failing batch rolls back and reports the driver code only, never values', async () => {
    const failing = {
      query: (...a) => pool.query(...a),
      getConnection: async () => {
        const c = await pool.getConnection();
        return {
          query: (sql, params) => {
            if (/INSERT INTO enquiries/.test(sql)) {
              return Promise.reject(Object.assign(new Error(`Duplicate entry '${String(9100000002)}' for key`), { code: 'ER_DUP_ENTRY' }));
            }
            return c.query(sql, params);
          },
          beginTransaction: () => c.beginTransaction(),
          commit: () => c.commit(),
          rollback: () => c.rollback(),
          release: () => c.release(),
        };
      },
    };
    const docs = [doc(1), doc(2), doc(3)];
    const err = await runMigration({ pool: failing, source: createSyntheticSource(docs), dryRun: false, batchSize: 2 }).catch((e) => e);
    expect(err).toBeInstanceOf(MigrationError);
    expect(err).toMatchObject({ code: 'BATCH_FAILED', message: 'Database operation failed (ER_DUP_ENTRY)', details: { batch: 1, dbCode: 'ER_DUP_ENTRY' } });
    expect(err.message).not.toContain('9100000002');
    expect(await count()).toBe(0);
    // The lock was released: a normal run can proceed.
    expect((await runMigration({ pool, source: createSyntheticSource(docs), dryRun: false })).status).toBe('completed');
  });

  /** A source whose content differs between the validation pass and the write pass. */
  function shiftingSource(firstRead, secondRead) {
    let reads = 0;
    return {
      name: 'synthetic',
      async *batches() {
        reads += 1;
        yield (reads === 1 ? firstRead : secondRead).map((d) => ({ ...d }));
      },
      async close() {},
    };
  }

  test('records that arrive during a run are left for the next --since run', async () => {
    const report = await runMigration({ pool, source: shiftingSource([doc(1)], [doc(1), doc(2)]), dryRun: false });
    expect(report.status).toBe('completed');
    expect(report.totals).toMatchObject({ inserted: 1, arrivedDuringRun: 1 });
    expect(await count()).toBe(1);
  });

  test('a validated record that becomes invalid stops the run', async () => {
    const err = await runMigration({ pool, source: shiftingSource([doc(1)], [doc(1, { mobile: 'bad' })]), dryRun: false }).catch((e) => e);
    expect(err).toMatchObject({ code: 'SOURCE_CHANGED', details: { legacyId: ID(1) } });
  });

  test('a validated record that disappears is reported as missing and the run is not reconciled', async () => {
    const report = await runMigration({ pool, source: shiftingSource([doc(1), doc(2), doc(3, { interest: 'Gold' })], [doc(1)]), dryRun: false, decisions: new Map([[ID(3), { action: 'exclude' }]]) });
    expect(report.status).toBe('not_reconciled');
    expect(report.reconciliation.verified.missing).toEqual([ID(2)]);
    expect(report.reconciliation.loaded).toBe(1);
  });

  test('a write that does not persist as validated is caught by the row-by-row check', async () => {
    const tampering = {
      query: (...a) => pool.query(...a),
      getConnection: async () => {
        const c = await pool.getConnection();
        return {
          query: async (sql, params) => {
            const r = await c.query(sql, params);
            if (/INSERT INTO enquiries/.test(sql)) {
              await c.query(
                "UPDATE enquiries SET message = 'tampered', business_id = (SELECT id FROM businesses WHERE slug = 'real-estate') WHERE legacy_mongo_id = ?",
                [ID(1)],
              );
            }
            return r;
          },
          beginTransaction: () => c.beginTransaction(),
          commit: () => c.commit(),
          rollback: () => c.rollback(),
          release: () => c.release(),
        };
      },
    };
    const report = await runMigration({ pool: tampering, source: createSyntheticSource([doc(1, { interest: 'Insurance' }), doc(2)]), dryRun: false });
    expect(report.status).toBe('not_reconciled');
    expect(report.reconciliation.verified).toEqual({ checked: 2, matched: 1, missing: [], mismatched: [ID(1)] });
    expect(report.reconciliation.byBusiness).toEqual([
      { business: 'insurance', expected: 1, actual: 0 },
      { business: 'loans', expected: 1, actual: 1 },
      { business: 'real-estate', expected: 0, actual: 1 },
    ]);
  });
});

describe('migrate CLI (synthetic source, disposable test database only)', () => {
  test('dry run by default; --write loads; exit codes reflect the status', async () => {
    const a = cliContext();
    expect(await run('migrate', ['--source', 'synthetic', '--count', '40', '--seed', '9'], a.ctx)).toBe(0);
    expect(JSON.parse(a.out.text())).toMatchObject({ mode: 'dry-run', status: 'ready', totals: { source: 40 } });
    expect(await count()).toBe(0);

    const reportFile = path.join(tmp, 'report.json');
    const b = cliContext();
    expect(await run('migrate', ['--source', 'synthetic', '--count', '40', '--seed', '9', '--write', '--batch-size', '7', '--report', reportFile], b.ctx)).toBe(0);
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    expect(report).toMatchObject({ mode: 'write', status: 'completed', batchSize: 7, totals: { inserted: 40 } });
    expect(fs.statSync(reportFile).mode & 0o777).toBe(0o600);
    expect(await count()).toBe(40);

    const c = cliContext();
    expect(await run('migrate', ['--source', 'synthetic', '--count', '40', '--seed', '9', '--write', '--report', reportFile], c.ctx)).toBe(1);
    expect(c.err.text()).toContain('--report file already exists');

    const d = cliContext();
    expect(await run('migrate', ['--source', 'synthetic', '--count', '40', '--seed', '9', '--since', '2024-01-01T00:20:00Z', '--dry-run'], d.ctx)).toBe(0);
    expect(JSON.parse(d.out.text()).totals).toMatchObject({ source: 20, unchanged: 20 });
  });

  test('a decisions file is applied; invalid files are refused', async () => {
    const file = path.join(tmp, 'decisions.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, decisions: [{ legacyId: 'ab'.padEnd(24, '0'), action: 'exclude' }] }));
    const a = cliContext();
    expect(await run('migrate', ['--source', 'synthetic', '--count', '5', '--decisions', file], a.ctx)).toBe(0);
    expect(JSON.parse(a.out.text()).decisions).toMatchObject({ supplied: 1, unused: ['ab'.padEnd(24, '0')] });

    const broken = path.join(tmp, 'broken.json');
    fs.writeFileSync(broken, '{not json');
    const b = cliContext();
    expect(await run('migrate', ['--source', 'synthetic', '--decisions', broken], b.ctx)).toBe(1);
    expect(b.err.text()).toBe('INVALID_DECISIONS: Decisions file could not be read as JSON\n');
    const c = cliContext();
    expect(await run('migrate', ['--source', 'synthetic', '--decisions', path.join(tmp, 'missing.json')], c.ctx)).toBe(1);
    expect(c.err.text()).toContain('INVALID_DECISIONS');
  });

  test('exit 1 when another run holds the lock; exit 2 when the load does not reconcile', async () => {
    const one = cliContext();
    const holder = await pool.getConnection();
    await holder.query('SELECT GET_LOCK(?, 0)', [RUN_LOCK]);
    try {
      expect(await run('migrate', ['--source', 'synthetic', '--count', '2', '--write'], one.ctx)).toBe(1);
      expect(one.err.text()).toBe('RUN_IN_PROGRESS: Another migration run holds the lock\n');
    } finally {
      await holder.query('SELECT RELEASE_LOCK(?)', [RUN_LOCK]);
      holder.release();
    }
    // Exit 2: reconciliation failure (an extra legacy row the source does not explain).
    await pool.query("INSERT INTO enquiries (public_id, legacy_mongo_id, full_name, mobile) VALUES (UUID(), ?, 'Synthetic Extra', '9100000099')", [ID(999)]);
    const two = cliContext();
    expect(await run('migrate', ['--source', 'synthetic', '--count', '3', '--write'], two.ctx)).toBe(2);
    expect(JSON.parse(two.out.text()).status).toBe('not_reconciled');
  });

  test('refuses any database not named *_test', async () => {
    const { ctx, err } = cliContext({ env: () => ({ ...h.env, DB_NAME: 'first_advisor' }), withPool: () => Promise.reject(new Error('must not connect')) });
    expect(await run('migrate', ['--source', 'synthetic'], ctx)).toBe(1);
    expect(err.text()).toBe('NOT_A_TEST_DATABASE: The synthetic source may only be used with a database whose name ends in "_test"\n');
  });

  test('default context: loads env, opens and closes its own pool', async () => {
    const out = capture();
    const err = capture();
    expect(await run('migrate', ['--source', 'synthetic', '--count', '3'], { stdout: out.stream, stderr: err.stream })).toBe(0);
    expect(JSON.parse(out.text()).status).toBe('ready');
    expect(err.text()).toBe('');
  });
});
