'use strict';

const { escapeLike } = require('../../lib/db');
const { dateRangePredicates } = require('../../lib/dateRange');

const FROM = `FROM enquiries e
  JOIN enquiry_statuses s ON s.id = e.status_id
  LEFT JOIN businesses b ON b.id = e.business_id
  LEFT JOIN admin_users au ON au.id = e.assigned_admin_id`;

// Latest outbox attempt per enquiry (§4.10, AS12 "latest SMS status").
const LATEST_SMS = (col) =>
  `(SELECT sn.${col} FROM sms_notifications sn WHERE sn.enquiry_id = e.id ORDER BY sn.id DESC LIMIT 1)`;

const COLUMNS = `e.id, e.public_id, e.business_id, e.full_name, e.mobile, e.email, e.subject, e.message,
         e.assigned_admin_id, e.created_at, e.updated_at,
         b.slug AS business_slug, b.name AS business_name,
         s.code AS status_code,
         au.public_id AS assignee_public_id, au.full_name AS assignee_name,
         ${LATEST_SMS('status')} AS latest_sms_status, ${LATEST_SMS('status_reason')} AS latest_sms_reason`;

const SELECT = `SELECT ${COLUMNS} ${FROM}`;

function serialize(r) {
  return {
    id: r.public_id,
    name: r.full_name,
    mobile: r.mobile,
    email: r.email,
    subject: r.subject,
    message: r.message,
    business: r.business_slug ? { slug: r.business_slug, name: r.business_name } : null,
    status: r.status_code,
    assignedTo: r.assignee_public_id ? { id: r.assignee_public_id, name: r.assignee_name } : null,
    latestSms: r.latest_sms_status ? { status: r.latest_sms_status, reason: r.latest_sms_reason } : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * Scope predicate (§4.6.1). Non-super: business_id IN (granted), which by SQL semantics
 * excludes NULL (Unassigned). Returns null when the scope is empty (short-circuit).
 */
function scopePredicate(scope) {
  if (scope.all) return { sql: '1 = 1', params: [] };
  if (scope.businessIds.length === 0) return null;
  return { sql: 'e.business_id IN (?)', params: [scope.businessIds] };
}

const SORTS = { 'createdAt:desc': 'e.created_at DESC, e.id DESC', 'createdAt:asc': 'e.created_at ASC, e.id ASC' };

/**
 * The scoped, filtered, soft-delete-excluded WHERE clause shared by the list and the CSV
 * export (§4.12: "the same scoped, filtered, soft-delete-excluded query").
 * Returns null when the result is necessarily empty.
 */
function buildFilter(scope, f) {
  const scopeP = scopePredicate(scope);
  if (!scopeP) return null;
  const where = ['e.deleted_at IS NULL', scopeP.sql];
  const params = [...scopeP.params];
  if (f.status) (where.push('s.code = ?'), params.push(f.status));
  if (f.business === 'unassigned') {
    if (!scope.all) return null;
    where.push('e.business_id IS NULL');
  } else if (f.business) {
    where.push('b.slug = ?'), params.push(f.business);
  }
  if (f.assignedTo) (where.push('au.public_id = ?'), params.push(f.assignedTo));
  // Date-only values are whole days in IST; full timestamps are exact instants (lib/dateRange.js).
  const range = dateRangePredicates('e.created_at', f);
  where.push(...range.conditions);
  params.push(...range.params);
  if (f.q) {
    const like = `%${escapeLike(f.q)}%`;
    where.push('(e.full_name LIKE ? OR e.mobile LIKE ? OR e.email LIKE ? OR e.subject LIKE ? OR e.message LIKE ?)');
    params.push(like, like, like, like, like);
  }
  return { clause: `WHERE ${where.join(' AND ')}`, params };
}

async function listEnquiries(db, scope, f) {
  const filter = buildFilter(scope, f);
  if (!filter) return { total: 0, items: [] };
  const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total ${FROM} ${filter.clause}`, filter.params);
  const [rows] = await db.query(`${SELECT} ${filter.clause} ORDER BY ${SORTS[f.sort]} LIMIT ? OFFSET ?`, [
    ...filter.params,
    f.limit,
    (f.page - 1) * f.limit,
  ]);
  return { total: Number(total), items: rows.map(serialize) };
}

/**
 * Export rows in keyset-paginated batches (bounded memory). Call inside one read-only
 * consistent-snapshot transaction so the count and the rows always agree.
 */
async function countFiltered(db, filter) {
  const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total ${FROM} ${filter.clause}`, filter.params);
  return Number(total);
}

async function* iterateFiltered(db, filter, sort, batchSize = 500) {
  const desc = sort === 'createdAt:desc';
  let cursor = null;
  for (;;) {
    const params = [...filter.params];
    let keyset = '';
    if (cursor) {
      keyset = ` AND (e.created_at, e.id) ${desc ? '<' : '>'} (?, ?)`;
      params.push(cursor.created_at, cursor.id);
    }
    const [rows] = await db.query(`${SELECT} ${filter.clause}${keyset} ORDER BY ${SORTS[sort]} LIMIT ?`, [...params, batchSize]);
    if (rows.length === 0) return;
    yield rows;
    if (rows.length < batchSize) return;
    cursor = rows[rows.length - 1];
  }
}

/** Fetch a non-deleted enquiry by public id (no scope applied; the caller decides). */
async function findByPublicId(db, publicId, { forUpdate = false } = {}) {
  const [rows] = await db.query(
    `${SELECT} WHERE e.public_id = ? AND e.deleted_at IS NULL${forUpdate ? ' FOR UPDATE OF e' : ''}`,
    [publicId],
  );
  return rows[0] || null;
}

function inScope(scope, row) {
  return scope.all || (row.business_id !== null && scope.businessIds.includes(row.business_id));
}

module.exports = { listEnquiries, findByPublicId, inScope, serialize, scopePredicate, buildFilter, countFiltered, iterateFiltered };
