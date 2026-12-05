'use strict';

const { randomUUID } = require('node:crypto');
const { ENQUIRY_LIMITS } = require('../config/limits');
const { withTransaction } = require('../lib/db');
const { BATCH_SIZE, WATERMARK_OVERLAP_MS, RUN_LOCK, REPORT_VERSION } = require('./constants');
const { MigrationError, dbFailure } = require('./errors');
const { createMapper, rowHash, SOURCE_COLUMNS } = require('./mapping');
const { resolve } = require('./decisions');
const { assertSource } = require('./source');

const SELECT_SOURCE_COLUMNS = `e.legacy_mongo_id, ${SOURCE_COLUMNS.map((c) => `e.${c}`).join(', ')}`;

async function loadReference(db) {
  const [businesses] = await db.query('SELECT id, slug, name, is_active FROM businesses');
  const [[status]] = await db.query("SELECT id FROM enquiry_statuses WHERE code = 'new'");
  return { businesses, newStatusId: status.id };
}

function chunks(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function fetchExisting(db, legacyIds, { forUpdate = false } = {}) {
  const [rows] = await db.query(
    `SELECT ${SELECT_SOURCE_COLUMNS} FROM enquiries e WHERE e.legacy_mongo_id IN (?)${forUpdate ? ' FOR UPDATE' : ''}`,
    [legacyIds],
  );
  return new Map(rows.map((r) => [r.legacy_mongo_id, r]));
}

function newReport({ mode, since, batchSize, startedAt, source }) {
  return {
    tool: 'migrate-from-mongo',
    reportVersion: REPORT_VERSION,
    mode,
    source,
    status: 'running',
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    since: since ? since.toISOString() : null,
    batchSize,
    limits: { ...ENQUIRY_LIMITS },
    totals: { source: 0, valid: 0, failed: 0, excluded: 0, duplicateOccurrences: 0, inserted: 0, updated: 0, unchanged: 0, arrivedDuringRun: 0 },
    normalization: { trimmed: {}, blankToNull: {} },
    failedRecords: [],
    oversized: [],
    unknownInterests: [],
    duplicates: { legacyIds: [], probable: [] },
    decisions: { supplied: 0, applied: 0, notNeeded: [], insufficient: [], unused: [] },
    reconciliation: null,
    maxChangedAt: null,
    nextSince: null,
    notes: [],
  };
}

const bump = (obj, key) => {
  obj[key] = (obj[key] || 0) + 1;
};

/**
 * Pass 1: read the whole window, map, validate and apply decisions. Writes nothing.
 * Returns the plan: legacyId → { outcome, hash, businessId, createdAt }.
 */
async function validatePass({ source, since, batchSize, mapper, decisions, report }) {
  const plan = new Map();
  const seen = new Set();
  const duplicates = new Set();
  const interests = new Map();
  const fingerprints = new Map();
  const usedDecisions = new Set();
  let position = 0;

  for await (const batch of source.batches({ since, batchSize })) {
    for (const doc of batch) {
      position += 1;
      report.totals.source += 1;
      const mapped = mapper(doc);
      const { legacyId } = mapped;
      if (mapped.changedAt && (!report.maxChangedAt || mapped.changedAt.toISOString() > report.maxChangedAt)) {
        report.maxChangedAt = mapped.changedAt.toISOString();
      }
      mapped.trimmed.forEach((f) => bump(report.normalization.trimmed, f));
      mapped.blanked.forEach((f) => bump(report.normalization.blankToNull, f));
      if (mapped.interestKey) {
        const entry = interests.get(mapped.interestKey) || { key: mapped.interestKey, count: 0 };
        entry.count += 1;
        interests.set(mapped.interestKey, entry);
      }
      for (const o of mapped.oversized) report.oversized.push({ legacyId, position, ...o });

      if (legacyId !== null) {
        if (seen.has(legacyId)) {
          duplicates.add(legacyId);
          report.totals.duplicateOccurrences += 1;
          continue;
        }
        seen.add(legacyId);
      }
      if (mapped.fingerprint) {
        const group = fingerprints.get(mapped.fingerprint) || [];
        group.push(legacyId);
        fingerprints.set(mapped.fingerprint, group);
      }

      const decision = legacyId !== null ? decisions.get(legacyId) : undefined;
      if (decision) usedDecisions.add(legacyId);
      const problemsBefore = mapped.problems;
      const { outcome, use } = resolve(mapped, decision);
      if (use === 'applied') report.decisions.applied += 1;
      if (use === 'not_needed') report.decisions.notNeeded.push(legacyId);
      if (use === 'insufficient') report.decisions.insufficient.push(legacyId);

      if (outcome === 'failed') {
        report.totals.failed += 1;
        report.failedRecords.push({ legacyId, position, problems: problemsBefore });
      } else if (outcome === 'exclude') {
        report.totals.excluded += 1;
        plan.set(legacyId, { outcome });
      } else {
        report.totals.valid += 1;
        plan.set(legacyId, { outcome, hash: rowHash(mapped.row), businessId: mapped.row.business_id, createdAt: mapped.row.created_at });
      }
    }
  }

  report.duplicates.legacyIds = [...duplicates];
  report.duplicates.probable = [...fingerprints.values()].filter((g) => g.length > 1).map((legacyIds) => ({ legacyIds }));
  report.unknownInterests = [...interests.values()];
  report.decisions.supplied = decisions.size;
  report.decisions.unused = [...decisions.keys()].filter((id) => !usedDecisions.has(id));
  return plan;
}

/** One batch, one transaction: insert new rows, update changed source columns, skip identical rows. */
async function upsertBatch(pool, rows, newStatusId) {
  return withTransaction(pool, async (conn) => {
    const existing = await fetchExisting(
      conn,
      rows.map((r) => r.legacy_mongo_id),
      { forUpdate: true },
    );
    const result = { inserted: 0, updated: 0, unchanged: 0 };
    const inserts = [];
    for (const row of rows) {
      const current = existing.get(row.legacy_mongo_id);
      if (!current) inserts.push(row);
      else if (rowHash(current) === rowHash(row)) result.unchanged += 1;
      else {
        // Source columns only: status, assignee, notes, SMS and soft delete are never touched.
        await conn.query(
          `UPDATE enquiries SET business_id = ?, full_name = ?, mobile = ?, email = ?, subject = ?, message = ?, created_at = ?
           WHERE legacy_mongo_id = ?`,
          [row.business_id, row.full_name, row.mobile, row.email, row.subject, row.message, row.created_at, row.legacy_mongo_id],
        );
        result.updated += 1;
      }
    }
    if (inserts.length) {
      await conn.query(
        `INSERT INTO enquiries (public_id, legacy_mongo_id, business_id, status_id, full_name, mobile, email, subject, message, created_at, updated_at)
         VALUES ?`,
        [
          inserts.map((r) => [
            randomUUID(),
            r.legacy_mongo_id,
            r.business_id,
            newStatusId, // D2: every migrated enquiry starts as `new`
            r.full_name,
            r.mobile,
            r.email,
            r.subject,
            r.message,
            r.created_at,
            r.updated_at,
          ]),
        ],
      );
      result.inserted = inserts.length;
    }
    return result;
  });
}

/** Pass 2 (write mode): re-read the window and upsert exactly the records validated in pass 1. */
async function writePass({ pool, source, since, batchSize, mapper, decisions, plan, newStatusId, report }) {
  let batchNo = 0;
  for await (const batch of source.batches({ since, batchSize })) {
    batchNo += 1;
    const rows = [];
    for (const doc of batch) {
      const mapped = mapper(doc);
      const planned = plan.get(mapped.legacyId);
      if (!planned) {
        // Arrived after pass 1: left for the next --since run (covered by the watermark).
        report.totals.arrivedDuringRun += 1;
        continue;
      }
      if (planned.outcome === 'exclude') continue;
      const { outcome } = resolve(mapped, decisions.get(mapped.legacyId));
      if (outcome !== 'load') {
        throw new MigrationError('SOURCE_CHANGED', 'A validated record changed and no longer passes validation; re-run', {
          legacyId: mapped.legacyId,
        });
      }
      planned.hash = rowHash(mapped.row);
      planned.businessId = mapped.row.business_id;
      planned.createdAt = mapped.row.created_at;
      planned.written = true;
      rows.push(mapped.row);
    }
    if (rows.length === 0) continue;
    let result;
    try {
      result = await upsertBatch(pool, rows, newStatusId);
    } catch (err) {
      throw dbFailure('BATCH_FAILED', err, { batch: batchNo });
    }
    report.totals.inserted += result.inserted;
    report.totals.updated += result.updated;
    report.totals.unchanged += result.unchanged;
  }
}

/** Dry run: classify against MySQL without writing (read-only queries). */
async function classifyPass(pool, plan, report, batchSize) {
  const ids = [...plan].filter(([, p]) => p.outcome === 'load').map(([id]) => id);
  for (const part of chunks(ids, batchSize)) {
    const existing = await fetchExisting(pool, part);
    for (const id of part) {
      const current = existing.get(id);
      if (!current) report.totals.inserted += 1;
      else if (rowHash(current) === plan.get(id).hash) report.totals.unchanged += 1;
      else report.totals.updated += 1;
    }
  }
}

const businessKey = (id, slugById) => (id === null ? 'unassigned' : slugById.get(id));

function range(dates) {
  if (dates.length === 0) return { min: null, max: null };
  const times = dates.map((d) => new Date(d).getTime());
  return { min: new Date(Math.min(...times)).toISOString(), max: new Date(Math.max(...times)).toISOString() };
}

/**
 * Reconciliation (§10.4, C11): source = loaded + excluded, plus a row-by-row check that every
 * loaded record is in MySQL with identical source columns, per-business counts and date range.
 */
async function reconcile({ pool, plan, report, businesses, batchSize, write }) {
  const slugById = new Map(businesses.map((b) => [b.id, b.slug]));
  const loadIds = [...plan].filter(([, p]) => p.outcome === 'load').map(([id]) => id);
  const loaded = write ? report.totals.inserted + report.totals.updated + report.totals.unchanged : loadIds.length;
  const rec = {
    formula: 'source = loaded + excluded (failed records and duplicate legacy ids block the load)',
    source: report.totals.source,
    loaded,
    excluded: report.totals.excluded,
    failed: report.totals.failed,
    duplicateOccurrences: report.totals.duplicateOccurrences,
    unexplained: 0,
    byBusiness: [],
    createdAt: { expected: range(loadIds.map((id) => plan.get(id).createdAt)), actual: null },
    verified: null,
    legacyRowsInMysql: null,
    legacyRowsNotInSource: null,
    reconciled: false,
  };
  rec.unexplained = rec.source - rec.loaded - rec.excluded - rec.failed - rec.duplicateOccurrences;

  const expected = new Map();
  for (const id of loadIds) {
    const k = businessKey(plan.get(id).businessId, slugById);
    expected.set(k, (expected.get(k) || 0) + 1);
  }

  if (!write) {
    rec.byBusiness = [...expected].map(([business, n]) => ({ business, expected: n, actual: null })).sort((a, b) => (a.business < b.business ? -1 : 1));
    rec.reconciled = rec.unexplained === 0 && rec.failed === 0 && rec.duplicateOccurrences === 0;
    return rec;
  }

  const actual = new Map();
  const actualDates = [];
  const verified = { checked: loadIds.length, matched: 0, missing: [], mismatched: [] };
  for (const part of chunks(loadIds, batchSize)) {
    const rows = await fetchExisting(pool, part);
    for (const id of part) {
      const row = rows.get(id);
      if (!row) {
        verified.missing.push(id);
        continue;
      }
      if (rowHash(row) === plan.get(id).hash) verified.matched += 1;
      else verified.mismatched.push(id);
      const k = businessKey(row.business_id, slugById);
      actual.set(k, (actual.get(k) || 0) + 1);
      actualDates.push(row.created_at);
    }
  }
  rec.verified = verified;
  rec.createdAt.actual = range(actualDates);
  rec.byBusiness = [...new Set([...expected.keys(), ...actual.keys()])]
    .sort()
    .map((business) => ({ business, expected: expected.get(business) || 0, actual: actual.get(business) || 0 }));

  if (report.since === null) {
    // Full run: MySQL must hold no legacy rows the source does not explain.
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM enquiries WHERE legacy_mongo_id IS NOT NULL');
    rec.legacyRowsInMysql = Number(n);
    rec.legacyRowsNotInSource = rec.legacyRowsInMysql - verified.matched - verified.mismatched.length;
  }

  rec.reconciled =
    rec.unexplained === 0 &&
    rec.failed === 0 &&
    loaded === loadIds.length &&
    verified.matched === loadIds.length &&
    rec.byBusiness.every((b) => b.expected === b.actual) &&
    rec.createdAt.expected.min === rec.createdAt.actual.min &&
    rec.createdAt.expected.max === rec.createdAt.actual.max &&
    (rec.legacyRowsNotInSource === null || rec.legacyRowsNotInSource === 0);
  return rec;
}

async function acquireRunLock(pool) {
  const conn = await pool.getConnection();
  const [[{ got }]] = await conn.query('SELECT GET_LOCK(?, 0) AS got', [RUN_LOCK]);
  if (Number(got) !== 1) {
    conn.release();
    throw new MigrationError('RUN_IN_PROGRESS', 'Another migration run holds the lock');
  }
  return async () => {
    await conn.query('SELECT RELEASE_LOCK(?)', [RUN_LOCK]);
    conn.release();
  };
}

/**
 * Runs the legacy load (design §10.4).
 *
 * dryRun (default): validates and classifies, writes nothing.
 * write: refuses to write anything while any record is unresolved (AS13) or any legacy id is
 * duplicated; otherwise upserts in batches and reconciles.
 *
 * The report contains counts, legacy ids, field names, problem codes and lengths only.
 */
async function runMigration({ pool, source, since = null, dryRun = true, decisions = new Map(), batchSize = BATCH_SIZE, now = () => new Date() }) {
  assertSource(source);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > BATCH_SIZE) {
    throw new MigrationError('INVALID_BATCH_SIZE', `Batch size must be 1–${BATCH_SIZE}`);
  }
  if (since !== null && !(since instanceof Date && !Number.isNaN(since.getTime()))) {
    throw new MigrationError('INVALID_SINCE', 'since must be a valid date');
  }
  const startedAt = now();
  const report = newReport({ mode: dryRun ? 'dry-run' : 'write', since, batchSize, startedAt, source: source.name });
  let release = null;
  try {
    if (!dryRun) release = await acquireRunLock(pool);
    const { businesses, newStatusId } = await loadReference(pool);
    const mapper = createMapper({ businesses });
    const plan = await validatePass({ source, since, batchSize, mapper, decisions, report });

    const blocked = report.totals.failed > 0 || report.duplicates.legacyIds.length > 0;
    if (blocked) {
      report.notes.push('Load blocked: every failed record needs a recorded decision and legacy ids must be unique (AS13). Nothing was written.');
    }
    if (dryRun) await classifyPass(pool, plan, report, batchSize);
    else if (!blocked) await writePass({ pool, source, since, batchSize, mapper, decisions, plan, newStatusId, report });

    if (dryRun || !blocked) {
      report.reconciliation = await reconcile({ pool, plan, report, businesses, batchSize, write: !dryRun });
    }
    if (dryRun) {
      report.status = blocked ? 'blocked' : 'ready';
      report.notes.push('Dry run: nothing was written. inserted/updated/unchanged are what a write run would do now.');
    } else if (blocked) report.status = 'blocked';
    else if (report.reconciliation.reconciled) {
      report.status = 'completed';
      report.nextSince = new Date(startedAt.getTime() - WATERMARK_OVERLAP_MS).toISOString();
    } else report.status = 'not_reconciled';
    return report;
  } finally {
    report.finishedAt = now().toISOString();
    if (release) await release();
    await source.close();
  }
}

module.exports = { runMigration, upsertBatch, loadReference };
