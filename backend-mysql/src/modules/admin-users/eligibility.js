'use strict';

const { flag } = require('../../lib/db');

/**
 * Single source of truth for assignee eligibility (AS11, AS14, C8):
 * active, role holds enquiries.update, and access to the company
 * (super_admin: all companies). For Unassigned (businessId null): super_admins only.
 */
function eligibleAssigneesSql(businessId) {
  if (businessId === null) {
    return {
      sql: `SELECT u.id, u.public_id, u.full_name FROM admin_users u JOIN roles r ON r.id = u.role_id
            WHERE u.is_active = TRUE AND r.code = 'super_admin'`,
      params: [],
    };
  }
  return {
    sql: `SELECT u.id, u.public_id, u.full_name FROM admin_users u JOIN roles r ON r.id = u.role_id
          WHERE u.is_active = TRUE
            AND EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                        WHERE rp.role_id = u.role_id AND p.code = 'enquiries.update')
            AND (r.code = 'super_admin'
                 OR EXISTS (SELECT 1 FROM admin_business_access g WHERE g.admin_id = u.id AND g.business_id = ?))`,
    params: [businessId],
  };
}

async function listEligibleAssignees(db, businessId) {
  const { sql, params } = eligibleAssigneesSql(businessId);
  const [rows] = await db.query(`${sql} ORDER BY u.full_name, u.id`, params);
  return rows.map((r) => ({ id: r.public_id, name: r.full_name }));
}

/**
 * The same rule as eligibleAssigneesSql, for ONE user, evaluated with locking (current) reads.
 * Only for use inside a transaction (enquiry assignment and re-classification).
 *
 * Why locking reads: user changes (deactivation, role change, company grants) lock the user's
 * admin_users row first. Locking that row here makes an assignment wait for such a change and
 * then see its committed result. A plain read would not: on TiDB, plain reads use the
 * transaction's start snapshot, so an enquiry could be assigned to a user who had just been
 * deactivated or lost access to the company.
 *
 * Each locking read has a single table in FROM and a plain FOR UPDATE (TiDB before v8.5.6
 * rejects FOR UPDATE OF), so it locks only admin_users / admin_business_access rows, for which
 * the application account holds UPDATE / DELETE. The role's permissions are reference data
 * (seeded by migrations, never changed by the application) and are read normally.
 */
async function isEligibleAssignee(db, adminId, businessId) {
  const [[u]] = await db.query(
    `SELECT u.is_active, u.role_id, (SELECT r.code FROM roles r WHERE r.id = u.role_id) AS role_code
     FROM admin_users u WHERE u.id = ? FOR UPDATE`,
    [adminId],
  );
  if (!u || !flag(u.is_active)) return false;
  const superAdmin = u.role_code === 'super_admin';
  if (businessId === null) return superAdmin;
  const [[perm]] = await db.query(
    `SELECT COUNT(*) AS n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ? AND p.code = 'enquiries.update'`,
    [u.role_id],
  );
  if (Number(perm.n) === 0) return false;
  if (superAdmin) return true;
  const [grants] = await db.query(
    'SELECT g.admin_id FROM admin_business_access g WHERE g.admin_id = ? AND g.business_id = ? FOR UPDATE',
    [adminId, businessId],
  );
  return grants.length > 0;
}

module.exports = { listEligibleAssignees, isEligibleAssignee };
