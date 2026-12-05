'use strict';

const { BOM, csvRow } = require('../lib/csv');
const { recordAudit } = require('../modules/audit/repository');
const repo = require('../modules/enquiries/repository');
const { HEADER, toCells, write } = require('../modules/enquiries/export');
const { MigrationError, dbFailure } = require('./errors');

/**
 * Rollback preparation (design §10.3 step 1, D7): every non-deleted enquiry created at or
 * after `since` (normally the cutover time), as CSV with the AS12 columns (status, business,
 * latest SMS status), oldest first. Soft-deleted enquiries are not exported but are counted.
 *
 * One read-only consistent snapshot, so the audited count equals the rows written. The audit
 * row (since, counts; no customer data) is written before any data.
 * The output contains customer PII: handle it as design §10.3 requires.
 */
async function exportEnquiriesSince(pool, { since, out, batchSize = 500 }) {
  if (!(since instanceof Date) || Number.isNaN(since.getTime())) {
    throw new MigrationError('INVALID_SINCE', 'since must be a valid date');
  }
  const filter = repo.buildFilter({ all: true }, { from: since });
  const conn = await pool.getConnection();
  try {
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const rowCount = await repo.countFiltered(conn, filter);
    const [[{ n }]] = await conn.query('SELECT COUNT(*) AS n FROM enquiries WHERE created_at >= ? AND deleted_at IS NOT NULL', [since]);
    const softDeletedNotExported = Number(n);
    await recordAudit(pool, {
      action: 'enquiry.rollback_exported',
      entityType: 'enquiry',
      changes: { since: since.toISOString(), rowCount, softDeletedNotExported },
    });
    await write(out, BOM + csvRow(HEADER));
    let written = 0;
    for await (const rows of repo.iterateFiltered(conn, filter, 'createdAt:asc', batchSize)) {
      await write(out, rows.map((r) => csvRow(toCells(r))).join(''));
      written += rows.length;
    }
    await conn.query('COMMIT');
    return { since: since.toISOString(), rowCount: written, softDeletedNotExported };
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => {});
    throw dbFailure('EXPORT_FAILED', err);
  } finally {
    conn.release();
  }
}

module.exports = { exportEnquiriesSince };
