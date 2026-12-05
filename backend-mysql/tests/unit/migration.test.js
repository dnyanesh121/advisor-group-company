'use strict';

const { Writable } = require('node:stream');
const { ENQUIRY_LIMITS } = require('../../src/config/limits');
const { createMapper, rowHash } = require('../../src/migration/mapping');
const { parseDecisions, resolve } = require('../../src/migration/decisions');
const { measureFieldLengths, percentile } = require('../../src/migration/measure');
const { MigrationError, dbFailure } = require('../../src/migration/errors');
const { run, parseSince } = require('../../src/migration/cli');
const src = require('../../src/migration/source');

// Same shape as the businesses table rows (is_active as returned by MySQL).
const BUSINESSES = [
  { id: 1, slug: 'group-of-companies', name: 'Group of Companies', is_active: 1 },
  { id: 2, slug: 'insurance', name: 'Insurance', is_active: 1 },
  { id: 4, slug: 'loans', name: 'Loans', is_active: 1 },
  { id: 9, slug: 'retired', name: 'Retired', is_active: 0 },
];
const T = new Date('2025-03-01T10:00:00.000Z');
const ID = (n) => n.toString(16).padStart(24, '0');
const doc = (over = {}) => ({ _id: ID(1), name: 'Synthetic Person', mobile: '9000000001', createdAt: T, updatedAt: T, __v: 0, ...over });
const codes = (m) => m.problems.map((p) => `${p.field}:${p.code}`);

function capture() {
  let text = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      text += chunk;
      cb();
    },
  });
  return { stream, text: () => text };
}

describe('source adapter (synthetic)', () => {
  test('changedAt prefers a valid updatedAt, falls back to createdAt, else null', () => {
    const later = new Date(T.getTime() + 1000);
    expect(src.changedAt({ createdAt: T, updatedAt: later })).toBe(later);
    expect(src.changedAt({ createdAt: T, updatedAt: new Date('nope') })).toBe(T);
    expect(src.changedAt({ createdAt: T })).toBe(T);
    expect(src.changedAt({ createdAt: 'yesterday' })).toBeNull();
  });

  test('--since window is inclusive and keeps undated documents so they are reported', () => {
    expect(src.inWindow(doc(), null)).toBe(true);
    expect(src.inWindow(doc(), T)).toBe(true);
    expect(src.inWindow(doc(), new Date(T.getTime() + 1))).toBe(false);
    expect(src.inWindow({ _id: ID(2) }, T)).toBe(true);
  });

  test('yields copies in (changedAt, _id) order, filtered and batched', async () => {
    const docs = [doc({ _id: ID(3) }), doc({ _id: ID(1), createdAt: new Date(T.getTime() + 5), updatedAt: undefined }), doc({ _id: ID(2) }), { _id: ID(9) }, doc({ _id: ID(2) }), { _id: ID(8) }];
    const source = src.createSyntheticSource(docs);
    const seen = [];
    for await (const batch of source.batches({ batchSize: 2 })) seen.push(batch.map((d) => d._id));
    expect(seen).toEqual([[ID(8), ID(9)], [ID(2), ID(2)], [ID(3), ID(1)]]);
    const [first] = (await source.batches({ batchSize: 10 }).next()).value;
    first.name = 'mutated';
    expect(docs.every((d) => d.name !== 'mutated')).toBe(true);
    const windowed = [];
    for await (const batch of source.batches({ since: new Date(T.getTime() + 1), batchSize: 10 })) windowed.push(...batch.map((d) => d._id));
    expect(windowed).toEqual([ID(8), ID(9), ID(1)]);
    expect(source.reads).toBe(3);
    await source.close();
  });

  test('assertSource rejects objects that are not adapters', () => {
    expect(() => src.assertSource(null)).toThrow(MigrationError);
    expect(() => src.assertSource({ batches() {} })).toThrow('batches() and close()');
    expect(() => src.assertSource(src.createSyntheticSource([]))).not.toThrow();
  });

  test('generated records are deterministic, obviously synthetic and valid', () => {
    const a = src.generateSyntheticRecords({ count: 300, seed: 7 });
    expect(src.generateSyntheticRecords({ count: 300, seed: 7 })).toEqual(a);
    expect(src.generateSyntheticRecords({ count: 300, seed: 8 })).not.toEqual(a);
    expect(new Set(a.map((d) => d._id)).size).toBe(300);
    const map = createMapper({ businesses: BUSINESSES.concat([
      { id: 3, slug: 'mutual-funds', name: 'Mutual Funds', is_active: 1 },
      { id: 5, slug: 'real-estate', name: 'Real Estate', is_active: 1 },
      { id: 6, slug: 'web-digital', name: 'Web and Digital', is_active: 1 },
    ]) });
    for (const d of a) {
      expect(d.name).toMatch(/^Synthetic Person \d+$/);
      expect(d.email === '' || d.email.endsWith('@example.test')).toBe(true);
      expect(map(d).problems).toEqual([]);
    }
    expect(a.some((d) => !('interest' in d))).toBe(true); // F2-shaped documents
    expect(a.some((d) => d.interest === '')).toBe(true); // F1 with no interest chosen
    expect(src.generateSyntheticRecords({ count: 1 })[0]._id).toMatch(/^[0-9a-f]{24}$/);
  });
});

describe('field mapping and validation (§10.4)', () => {
  const map = createMapper({ businesses: BUSINESSES });

  test('maps a valid document; empty and blank optionals become NULL; interest exact → business', () => {
    const m = map(doc({ email: '', subject: '   ', message: 'Hello', interest: 'Loans', updatedAt: undefined }));
    expect(m.problems).toEqual([]);
    expect(m.row).toEqual({
      legacy_mongo_id: ID(1),
      business_id: 4,
      full_name: 'Synthetic Person',
      mobile: '9000000001',
      email: null,
      subject: null,
      message: 'Hello',
      created_at: T,
      updated_at: T,
    });
    expect(m.blanked).toEqual(['subject']);
    expect(m.trimmed).toEqual([]);
    expect(m.changedAt).toBe(T);
  });

  test('empty / absent interest → Unassigned (NULL)', () => {
    expect(map(doc({ interest: '' })).row.business_id).toBeNull();
    expect(map(doc()).row.business_id).toBeNull();
  });

  test('surrounding whitespace is trimmed and reported, never silently', () => {
    const m = map(doc({ name: '  Synthetic Person ', email: ' a@example.test', interest: ' Insurance ' }));
    expect(m.problems).toEqual([]);
    expect(m.row.full_name).toBe('Synthetic Person');
    expect(m.row.email).toBe('a@example.test');
    expect(m.row.business_id).toBe(2);
    expect(m.trimmed.sort()).toEqual(['email', 'interest', 'name']);
  });

  test('interest matching is exact and case-sensitive; inactive businesses do not match (AS4)', () => {
    for (const v of ['insurance', 'INSURANCE', 'Gold', 'Retired']) {
      const m = map(doc({ interest: v }));
      expect(codes(m)).toEqual(['interest:unknown']);
      expect(m.interestKey).toMatch(/^[0-9a-f]{16}$/);
    }
    expect(map(doc({ interest: 'Gold' })).interestKey).toBe(map(doc({ interest: ' Gold' })).interestKey);
    expect(map(doc({ interest: 'Gold' })).interestKey).not.toBe(map(doc({ interest: 'Silver' })).interestKey);
  });

  test('every rule failure is a problem with a field and a code only', () => {
    expect(codes(map(doc({ _id: 'not-an-object-id' })))).toEqual(['_id:invalid_id']);
    expect(codes(map(doc({ _id: ID(1).toUpperCase().replace(/0/g, 'A') })))).toEqual(['_id:invalid_id']);
    expect(codes(map(doc({ name: undefined })))).toEqual(['name:missing']);
    expect(codes(map(doc({ name: '   ' })))).toEqual(['name:missing']);
    expect(codes(map(doc({ name: 42 })))).toEqual(['name:not_text']);
    expect(codes(map(doc({ name: 'Tab\there' })))).toEqual(['name:control_chars']);
    expect(codes(map(doc({ mobile: undefined })))).toEqual(['mobile:missing']);
    expect(codes(map(doc({ mobile: null })))).toEqual(['mobile:missing']);
    expect(codes(map(doc({ mobile: '' })))).toEqual(['mobile:missing']);
    expect(codes(map(doc({ mobile: '900000000' })))).toEqual(['mobile:invalid']);
    expect(codes(map(doc({ mobile: ' 9000000001' })))).toEqual(['mobile:invalid']);
    expect(codes(map(doc({ mobile: 9000000001 })))).toEqual(['mobile:invalid']);
    expect(codes(map(doc({ email: 'no-at-sign' })))).toEqual(['email:invalid']);
    expect(codes(map(doc({ subject: { x: 1 } })))).toEqual(['subject:not_text']);
    expect(codes(map(doc({ createdAt: undefined, updatedAt: undefined })))).toEqual(['createdAt:invalid']);
    expect(codes(map(doc({ createdAt: new Date('x') })))).toEqual(['createdAt:invalid']);
    const many = map(doc({ name: null, mobile: 'x', interest: 'Gold' }));
    expect(codes(many)).toEqual(['name:missing', 'mobile:invalid', 'interest:unknown']);
    expect(many.fingerprint).toBeNull();
  });

  test('over-length values fail and are listed in the oversized section; nothing is truncated (AS1, AS13)', () => {
    const m = map(doc({ name: 'n'.repeat(101), subject: 's'.repeat(151), message: 'm'.repeat(2001), email: `${'e'.repeat(250)}@x.test` }));
    expect(codes(m)).toEqual(['name:too_long', 'email:too_long', 'subject:too_long', 'message:too_long']);
    expect(m.oversized).toEqual([
      { field: 'name', length: 101, limit: 100, provisional: true },
      { field: 'email', length: 257, limit: 254, provisional: false },
      { field: 'subject', length: 151, limit: 150, provisional: true },
      { field: 'message', length: 2001, limit: 2000, provisional: true },
    ]);
    expect(m.row.full_name).toHaveLength(101);
  });

  test('limits count code points like MySQL (emoji = 1)', () => {
    expect(map(doc({ name: '😀'.repeat(ENQUIRY_LIMITS.name) })).problems).toEqual([]);
    expect(codes(map(doc({ name: '😀'.repeat(ENQUIRY_LIMITS.name + 1) })))).toEqual(['name:too_long']);
    expect(map(doc({ message: 'x'.repeat(ENQUIRY_LIMITS.message) })).problems).toEqual([]);
  });

  test('uses the limits it is given (provisional flag carried into the report)', () => {
    const strict = createMapper({ businesses: BUSINESSES, limits: { ...ENQUIRY_LIMITS, provisional: false, name: 5 } });
    expect(strict(doc({ name: 'Sixsix' })).oversized).toEqual([{ field: 'name', length: 6, limit: 5, provisional: false }]);
  });

  test('probable-duplicate fingerprint: same person + text + interest, case-insensitive name', () => {
    const a = map(doc({ message: 'Hi' }));
    expect(map(doc({ _id: ID(2), name: 'SYNTHETIC person', message: 'Hi' })).fingerprint).toBe(a.fingerprint);
    expect(map(doc({ _id: ID(2), message: 'Other' })).fingerprint).not.toBe(a.fingerprint);
    expect(createMapper({ businesses: BUSINESSES })(doc({ message: 'Hi' })).fingerprint).not.toBe(a.fingerprint); // per-run key
  });

  test('rowHash covers exactly the source columns', () => {
    const r = map(doc()).row;
    expect(rowHash(r)).toBe(rowHash({ ...r, updated_at: new Date(0), legacy_mongo_id: 'other' }));
    expect(rowHash(r)).toBe(rowHash({ ...r, created_at: T.toISOString() }));
    expect(rowHash(r)).not.toBe(rowHash({ ...r, message: 'x' }));
    const { email, ...withoutEmail } = r; // eslint-disable-line no-unused-vars
    expect(rowHash(withoutEmail)).toBe(rowHash(r));
  });
});

describe('per-record decisions (AS13)', () => {
  const map = createMapper({ businesses: BUSINESSES });
  const file = (decisions) => ({ version: 1, decisions });

  test('parses valid decisions keyed by legacy id', () => {
    const d = parseDecisions(
      file([
        { legacyId: ID(1), action: 'keep_unassigned' },
        { legacyId: ID(2), action: 'map_business', business: 'loans' },
        { legacyId: ID(3), action: 'exclude', reference: 'ticket-1' },
      ]),
      BUSINESSES,
    );
    expect([...d]).toEqual([
      [ID(1), { action: 'keep_unassigned' }],
      [ID(2), { action: 'map_business', businessId: 4 }],
      [ID(3), { action: 'exclude' }],
    ]);
  });

  test('rejects malformed files naming the path only, never values', () => {
    expect(() => parseDecisions({ version: 2, decisions: [] }, BUSINESSES)).toThrow('invalid at: version');
    expect(() => parseDecisions(null, BUSINESSES)).toThrow('invalid at: (root)');
    expect(() => parseDecisions(file([{ legacyId: 'Synthetic Person', action: 'exclude' }]), BUSINESSES)).toThrow(/at: decisions\.0\.legacyId$/);
    expect(() => parseDecisions(file([{ legacyId: ID(1), action: 'exclude', note: 'x' }]), BUSINESSES)).toThrow('decisions.0');
    expect(() => parseDecisions(file([{ legacyId: ID(1), action: 'exclude' }, { legacyId: ID(1), action: 'exclude' }]), BUSINESSES)).toThrow('Duplicate decision at decisions.1');
    expect(() => parseDecisions(file([{ legacyId: ID(1), action: 'map_business', business: 'retired' }]), BUSINESSES)).toThrow('Unknown or inactive business at decisions.0');
    expect(() => parseDecisions(file([{ legacyId: ID(1), action: 'map_business' }]), BUSINESSES)).toThrow('Unknown or inactive business');
    expect(() => parseDecisions(file([{ legacyId: ID(1), action: 'exclude', business: 'loans' }]), BUSINESSES)).toThrow('Unexpected business at decisions.0');
  });

  test('resolve: no decision, exclude, interest-only fixes, not needed and insufficient', () => {
    expect(resolve(map(doc()), undefined)).toEqual({ outcome: 'load', use: null });
    expect(resolve(map(doc({ mobile: 'x' })), undefined)).toEqual({ outcome: 'failed', use: null });
    expect(resolve(map(doc({ mobile: 'x' })), { action: 'exclude' })).toEqual({ outcome: 'exclude', use: 'applied' });
    expect(resolve(map(doc()), { action: 'keep_unassigned' })).toEqual({ outcome: 'load', use: 'not_needed' });

    const gold = map(doc({ interest: 'Gold' }));
    expect(resolve(gold, { action: 'keep_unassigned' })).toEqual({ outcome: 'load', use: 'applied' });
    expect(gold.row.business_id).toBeNull();
    expect(gold.problems).toEqual([]);
    const mapped = map(doc({ interest: 'Gold' }));
    resolve(mapped, { action: 'map_business', businessId: 4 });
    expect(mapped.row.business_id).toBe(4);

    expect(resolve(map(doc({ interest: 'Gold', mobile: 'x' })), { action: 'keep_unassigned' })).toEqual({ outcome: 'failed', use: 'insufficient' });
  });
});

describe('field-length measurement (aggregates only)', () => {
  const records = [
    doc({ _id: ID(1), name: 'Ab', message: 'x'.repeat(10), email: 'a@example.test', interest: 'Loans' }),
    doc({ _id: ID(2), name: ' Abcd ', message: 'y'.repeat(2500), email: '', mobile: '123' }),
    doc({ _id: ID(3), name: 'Abc', message: null, subject: 7, mobile: undefined }),
    doc({ _id: ID(4), name: '😀😀', message: '   ', mobile: 9000000001 }),
  ];

  test('percentile is nearest-rank over the histogram', () => {
    const hist = new Map([[1, 1], [5, 2], [9, 1]]);
    expect(percentile(hist, 4, 0.5)).toBe(5);
    expect(percentile(hist, 4, 0.25)).toBe(1);
    expect(percentile(hist, 4, 0.999)).toBe(9);
    expect(percentile(hist, 4, 0)).toBe(1);
  });

  test('reports counts, max, percentiles and counts above limits; nothing else', async () => {
    const source = src.createSyntheticSource(records);
    const closed = jest.spyOn(source, 'close');
    const r = await measureFieldLengths(source, { candidates: { message: [5, 3000], name: [3, 100] } });
    expect(closed).toHaveBeenCalled();
    expect(r.records).toBe(4);
    expect(r.fields.name).toEqual({
      present: 4,
      missing: 0,
      blank: 0,
      notText: 0,
      max: 4,
      percentiles: { p50: 2, p90: 4, p95: 4, p99: 4, p999: 4 },
      above: { 3: 1, 100: 0 },
    });
    expect(r.fields.message).toMatchObject({ present: 2, missing: 1, blank: 1, max: 2500, above: { 5: 2, 2000: 1, 3000: 0 } });
    expect(r.fields.subject).toMatchObject({ present: 0, missing: 3, notText: 1, max: null, percentiles: { p50: null } });
    expect(r.fields.email).toMatchObject({ present: 1, blank: 1, missing: 2, above: { 254: 0 } });
    expect(r.fields.interest).toMatchObject({ present: 1, above: {} });
    expect(r.mobile).toEqual({ valid: 1, invalid: 2, missing: 1 });
    expect(r.provisionalLimits).toEqual(ENQUIRY_LIMITS);
    // No values or ids anywhere in the output.
    const text = JSON.stringify(r);
    for (const d of records) {
      expect(text).not.toContain(d._id);
      if (typeof d.name === 'string') expect(text).not.toContain(d.name.trim());
    }
    expect(text).not.toContain('example.test');
  });

  test('applies the since window and closes the source on failure', async () => {
    const r = await measureFieldLengths(src.createSyntheticSource(records), { since: new Date(T.getTime() + 1) });
    expect(r.records).toBe(0);
    expect(r.since).toBe(new Date(T.getTime() + 1).toISOString());
    const close = jest.fn();
    const broken = {
      name: 'broken',
      close,
      async *batches() {
        throw new Error('boom');
      },
    };
    await expect(measureFieldLengths(broken)).rejects.toThrow('boom');
    expect(close).toHaveBeenCalled();
  });
});

describe('errors', () => {
  test('dbFailure keeps the driver code, never the driver message', () => {
    const e = dbFailure('X', Object.assign(new Error("Duplicate entry '9000000001'"), { code: 'ER_DUP_ENTRY' }), { batch: 2 });
    expect(e.message).toBe('Database operation failed (ER_DUP_ENTRY)');
    expect(e.details).toEqual({ batch: 2, dbCode: 'ER_DUP_ENTRY' });
    expect(dbFailure('X', null).message).toBe('Database operation failed (unknown)');
    expect(dbFailure('X', new Error('x')).details.dbCode).toBeNull();
  });
});

describe('CLI (no database)', () => {
  const io = () => {
    const out = capture();
    const err = capture();
    return { out, err, ctx: { stdout: out.stream, stderr: err.stream, env: () => { throw new Error('no database in unit tests'); } } };
  };

  test('parseSince requires ISO 8601 with a zone', () => {
    expect(parseSince(undefined)).toBeNull();
    expect(parseSince('2026-12-05T10:00:00Z').toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(parseSince('2026-12-05T15:30+05:30').toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(parseSince('2026-12-05T10:00:00.5Z').toISOString()).toBe('2026-12-05T10:00:00.500Z');
    for (const bad of ['2026-12-05', '2026-12-05T10:00:00', 'yesterday', '2026-13-45T10:00:00Z']) {
      expect(() => parseSince(bad)).toThrow('--since must be an ISO 8601');
    }
  });

  test('measure prints aggregates for synthetic records', async () => {
    const { out, ctx } = io();
    expect(await run('measure', ['--source', 'synthetic', '--count', '25', '--seed', '3', '--candidate', 'message=50', '--candidate', 'message=80', '--candidate', 'name=20'], ctx)).toBe(0);
    const r = JSON.parse(out.text());
    expect(r.records).toBe(25);
    expect(Object.keys(r.fields.message.above)).toEqual(['50', '80', '2000']);
    expect(Object.keys(r.fields.name.above)).toEqual(['20', '100']);
    expect(out.text()).not.toMatch(/Synthetic Person|example\.test/);
  });

  test('measure with defaults and a since window', async () => {
    const { out, ctx } = io();
    expect(await run('measure', ['--source', 'synthetic', '--since', '2030-01-01T00:00:00Z'], ctx)).toBe(0);
    expect(JSON.parse(out.text()).records).toBe(0);
  });

  test.each([
    [['--source', 'mongo'], 'SOURCE_NOT_AVAILABLE: The MongoDB source adapter is not implemented'],
    [['--source', 'file'], 'INVALID_ARGUMENT: --source must be "synthetic"'],
    [[], 'INVALID_ARGUMENT: --source must be "synthetic"'],
    [['--source', 'synthetic', '--count=-1'], 'INVALID_ARGUMENT: --count must be an integer'],
    [['--source', 'synthetic', '--count', '1.5'], 'INVALID_ARGUMENT: --count must be an integer'],
    [['--source', 'synthetic', '--seed', '99999999999'], 'INVALID_ARGUMENT: --seed must be an integer'],
    [['--source', 'synthetic', '--candidate', 'mobile=5'], 'INVALID_ARGUMENT: --candidate must be field=N'],
    [['--source', 'synthetic', '--candidate', 'name'], 'INVALID_ARGUMENT: --candidate must be field=N'],
    [['--source', 'synthetic', '--since', 'today'], 'INVALID_SINCE'],
    [['--source', 'synthetic', '--unknown'], 'INVALID_ARGUMENT: unknown or malformed option'],
  ])('measure %j fails with a safe message', async (argv, message) => {
    const { err, ctx } = io();
    expect(await run('measure', argv, ctx)).toBe(1);
    expect(err.text()).toContain(message);
  });

  test('usage is printed for argument errors only', async () => {
    const a = io();
    await run('measure', ['--source', 'file'], a.ctx);
    expect(a.err.text()).toContain('usage: measure-field-lengths');
    const b = io();
    await run('measure', ['--source', 'mongo'], b.ctx);
    expect(b.err.text()).not.toContain('usage:');
  });

  test('migrate refuses the MongoDB source and bad arguments before touching any database', async () => {
    for (const argv of [
      ['--source', 'mongo'],
      ['--source', 'synthetic', '--write', '--dry-run'],
      ['--source', 'synthetic', '--batch-size', '501'],
      ['--source', 'synthetic', '--batch-size', '0'],
      ['--source', 'synthetic', '--since', '2026-01-01'],
    ]) {
      const { err, ctx } = io();
      const env = jest.spyOn(ctx, 'env');
      expect(await run('migrate', argv, ctx)).toBe(1);
      expect(env).not.toHaveBeenCalled();
      expect(err.text()).toMatch(/^(SOURCE_NOT_AVAILABLE|INVALID_ARGUMENT|INVALID_SINCE): /);
    }
  });

  test('export-since requires --since and --out', async () => {
    const { err, ctx } = io();
    expect(await run('export-since', ['--since', '2026-01-01T00:00:00Z'], ctx)).toBe(1);
    expect(err.text()).toContain('--since and --out are required');
    expect(err.text()).toContain('usage: export-enquiries-since');
  });

  test('defaults to the process streams when no context is given', async () => {
    const write = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(await run('measure', ['--source', 'mongo'])).toBe(1);
      expect(write).toHaveBeenCalledWith(expect.stringContaining('SOURCE_NOT_AVAILABLE'));
    } finally {
      write.mockRestore();
    }
  });

  test('unexpected errors print a code only', async () => {
    const { err, ctx } = io();
    expect(await run('migrate', ['--source', 'synthetic'], ctx)).toBe(1);
    expect(err.text()).toBe('ERROR: unexpected failure\n');
    const second = io();
    second.ctx.env = () => {
      throw Object.assign(new Error('secret detail'), { code: 'E_SOMETHING' });
    };
    expect(await run('migrate', ['--source', 'synthetic'], second.ctx)).toBe(1);
    expect(second.err.text()).toBe('ERROR: E_SOMETHING\n');
  });
});
