'use strict';

const { BOM, csvRow } = require('../../lib/csv');
const { recordAudit } = require('../audit/repository');
const repo = require('./repository');

/** AS12 columns, in order. */
const HEADER = [
  'Enquiry ID',
  'Created At (UTC)',
  'Business',
  'Status',
  'Name',
  'Mobile',
  'Email',
  'Subject',
  'Message',
  'Assignee',
  'Latest SMS Status',
];

function toCells(r) {
  return [
    r.public_id,
    r.created_at.toISOString(),
    r.business_name || 'Unassigned',
    r.status_code,
    r.full_name,
    r.mobile,
    r.email,
    r.subject,
    r.message,
    r.assignee_name,
    r.latest_sms_status ? `${r.latest_sms_status}${r.latest_sms_reason ? ` (${r.latest_sms_reason})` : ''}` : null,
  ];
}

/** Respects back-pressure; resolves early if the client goes away. */
function write(res, chunk) {
  if (res.write(chunk)) return undefined;
  return new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
  });
}

/**
 * The audit row records filters and the row count only (AS12), never customer data.
 * The free-text search term may itself be customer data (a name or mobile), so only
 * whether a search was used is recorded.
 */
function auditFilters(f) {
  const { q, page, limit, ...rest } = f; // eslint-disable-line no-unused-vars
  return { ...rest, search: Boolean(q) };
}

function fileName(f, now = new Date()) {
  return `enquiries-${f.business || 'all'}-${now.toISOString().slice(0, 10)}.csv`;
}

/**
 * CSV export (§4.12, AS12). One consistent-snapshot transaction, so the audited row count
 * equals the rows streamed. The audit row is committed before any data leaves.
 * No READ ONLY clause: TiDB rejects `WITH CONSISTENT SNAPSHOT, READ ONLY` (syntax error) and
 * refuses a bare `READ ONLY` (noop function). This connection only ever runs SELECTs (the
 * audit row goes through the pool), which the export integration tests assert.
 */
async function exportEnquiries(pool, { ctx, scope, filters, res, logger }) {
  const filter = repo.buildFilter(scope, filters);
  const conn = await pool.getConnection();
  try {
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const rowCount = filter ? await repo.countFiltered(conn, filter) : 0;
    await recordAudit(pool, {
      ...ctx,
      action: 'enquiry.exported',
      entityType: 'enquiry',
      changes: { filters: auditFilters(filters), rowCount },
    });

    res.status(200).set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fileName(filters)}"`,
      'Cache-Control': 'no-store',
    });
    await write(res, BOM + csvRow(HEADER));
    if (filter) {
      for await (const rows of repo.iterateFiltered(conn, filter, filters.sort)) {
        if (res.destroyed) break;
        await write(res, rows.map((r) => csvRow(toCells(r))).join(''));
      }
    }
    await conn.query('COMMIT');
    res.end();
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => {});
    if (!res.headersSent) throw err;
    logger.error({ reqId: ctx.requestId, code: err && err.code }, 'csv export failed mid-stream');
    res.destroy(err);
  } finally {
    conn.release();
  }
}

module.exports = { exportEnquiries, HEADER, toCells, auditFilters, fileName, write };
