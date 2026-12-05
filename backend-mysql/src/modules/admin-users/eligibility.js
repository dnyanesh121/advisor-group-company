'use strict';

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

async function isEligibleAssignee(db, adminId, businessId) {
  const { sql, params } = eligibleAssigneesSql(businessId);
  const [rows] = await db.query(`${sql} AND u.id = ?`, [...params, adminId]);
  return rows.length === 1;
}

module.exports = { listEligibleAssignees, isEligibleAssignee };
