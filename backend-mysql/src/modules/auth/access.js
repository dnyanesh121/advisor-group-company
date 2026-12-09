'use strict';

/** Permission codes for a role, loaded per request (design §4.6.1: not cached in the session). */
async function loadPermissions(db, roleId) {
  const [rows] = await db.query(
    `SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ? ORDER BY p.id`,
    [roleId],
  );
  return rows.map((r) => r.code);
}

/**
 * Company scope (C3). super_admin: all companies AND Unassigned. Others: granted
 * business ids only (Unassigned never included).
 */
async function loadScope(db, { adminId, roleCode }) {
  if (roleCode === 'super_admin') {
    const [rows] = await db.query('SELECT id, slug, name FROM businesses ORDER BY sort_order, id');
    return { all: true, businessIds: rows.map((r) => r.id), businesses: rows };
  }
  const [rows] = await db.query(
    `SELECT b.id, b.slug, b.name FROM admin_business_access g JOIN businesses b ON b.id = g.business_id
     WHERE g.admin_id = ? ORDER BY b.sort_order, b.id`,
    [adminId],
  );
  return { all: false, businessIds: rows.map((r) => r.id), businesses: rows };
}

module.exports = { loadPermissions, loadScope };
