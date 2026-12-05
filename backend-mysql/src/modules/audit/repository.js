'use strict';

/**
 * Writes one audit row. `changes` must contain ids/codes only: never customer PII,
 * passwords, hashes or tokens (design §3.5). Use the transaction connection so the
 * audit row commits or rolls back together with the change it records.
 */
async function recordAudit(db, { adminId = null, action, entityType, entityId = null, changes = null, ip = null, requestId = null }) {
  await db.query(
    `INSERT INTO audit_logs (admin_id, action, entity_type, entity_id, changes, ip_address, request_id)
     VALUES (?, ?, ?, ?, ?, INET6_ATON(?), ?)`,
    [adminId, action, entityType, entityId, changes === null ? null : JSON.stringify(changes), ip, requestId],
  );
}

/** Context helper for route handlers. */
function auditContext(req) {
  return { adminId: req.admin ? req.admin.id : null, ip: req.ip || null, requestId: req.id };
}

async function listAudit(pool, { page, limit, action, entityType, entityId, from, to }) {
  const where = [];
  const params = [];
  if (action) (where.push('a.action = ?'), params.push(action));
  if (entityType) (where.push('a.entity_type = ?'), params.push(entityType));
  if (entityId) (where.push('a.entity_id = ?'), params.push(entityId));
  if (from) (where.push('a.created_at >= ?'), params.push(new Date(from)));
  if (to) (where.push('a.created_at <= ?'), params.push(new Date(to)));
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM audit_logs a ${clause}`, params);
  const [rows] = await pool.query(
    `SELECT a.id, a.action, a.entity_type, a.entity_id, a.changes, a.request_id, a.created_at,
            u.public_id AS admin_public_id, u.full_name AS admin_name
     FROM audit_logs a LEFT JOIN admin_users u ON u.id = a.admin_id
     ${clause} ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit],
  );
  return {
    total: Number(total),
    items: rows.map((r) => ({
      id: String(r.id),
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      changes: r.changes,
      admin: r.admin_public_id ? { id: r.admin_public_id, name: r.admin_name } : null,
      requestId: r.request_id,
      createdAt: r.created_at,
    })),
  };
}

module.exports = { recordAudit, auditContext, listAudit };
