'use strict';

const { randomUUID } = require('node:crypto');
const { AppError } = require('../../lib/errors');
const { withTransaction } = require('../../lib/db');
const password = require('../../lib/password');
const { recordAudit } = require('../audit/repository');
const { revokeAllForAdmin } = require('../auth/sessions');

function policyError(problems, field) {
  const err = new AppError(400, 'VALIDATION', 'Validation failed');
  err.errors = problems.map((message) => ({ field, message }));
  return err;
}

async function roleIdFor(db, code) {
  const [[r]] = await db.query('SELECT id FROM roles WHERE code = ?', [code]);
  return r.id;
}

/** Resolve business slugs to ids; unknown slug → 400. super_admin takes no grants (scope = all). */
async function resolveGrants(db, role, slugs) {
  const unique = [...new Set(slugs)];
  if (role === 'super_admin' && unique.length) {
    throw policyError(['super_admin has access to all companies; do not set businesses'], 'businesses');
  }
  if (!unique.length) return [];
  const [rows] = await db.query('SELECT id, slug FROM businesses WHERE slug IN (?)', [unique]);
  if (rows.length !== unique.length) throw policyError(['Unknown business'], 'businesses');
  return rows;
}

/**
 * A user's company grants (slugs, in business sort order). forUpdate: a locking (current) read
 * with admin_business_access as the only table in FROM (same result and order), so a plain
 * FOR UPDATE locks only that user's grant rows; on MySQL it needs SELECT and DELETE on the table.
 */
async function grantsOf(db, adminId, { forUpdate = false } = {}) {
  const sql = forUpdate
    ? `SELECT (SELECT b.slug FROM businesses b WHERE b.id = g.business_id) AS slug FROM admin_business_access g
       WHERE g.admin_id = ? ORDER BY (SELECT b.sort_order FROM businesses b WHERE b.id = g.business_id), g.business_id FOR UPDATE`
    : `SELECT b.slug FROM admin_business_access g JOIN businesses b ON b.id = g.business_id
     WHERE g.admin_id = ? ORDER BY b.sort_order, b.id`;
  const [rows] = await db.query(sql, [adminId]);
  return rows.map((r) => r.slug);
}

function serializeUser(u, businesses) {
  return {
    id: u.public_id,
    email: u.email,
    name: u.full_name,
    role: u.role_code,
    isActive: Boolean(u.is_active),
    mustChangePassword: u.password_changed_at === null,
    businesses,
    lastLoginAt: u.last_login_at,
    createdAt: u.created_at,
  };
}

const USER_SELECT = `SELECT u.id, u.public_id, u.email, u.full_name, u.is_active, u.password_changed_at,
  u.last_login_at, u.created_at, u.role_id, r.code AS role_code
  FROM admin_users u JOIN roles r ON r.id = u.role_id`;

/**
 * Locking read of one admin user: the same columns as USER_SELECT, with admin_users as the
 * only table in FROM and role_code from a scalar subquery, so a plain FOR UPDATE locks only
 * the user row. `FOR UPDATE OF u` fails on TiDB before v8.5.6, and a plain FOR UPDATE over
 * the join would lock roles rows and need UPDATE on roles on MySQL (see enquiries/repository.js).
 * role_id is a NOT NULL foreign key, so the subquery always matches, as the inner join did.
 */
const USER_LOCK_SELECT = `SELECT u.id, u.public_id, u.email, u.full_name, u.is_active, u.password_changed_at,
  u.last_login_at, u.created_at, u.role_id, (SELECT r.code FROM roles r WHERE r.id = u.role_id) AS role_code
  FROM admin_users u`;

async function findUser(db, publicId, { forUpdate }) {
  const sql = forUpdate ? `${USER_LOCK_SELECT} WHERE u.public_id = ? FOR UPDATE` : `${USER_SELECT} WHERE u.public_id = ?`;
  const [rows] = await db.query(sql, [publicId]);
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND', 'User not found');
  return rows[0];
}

async function listUsers(pool) {
  const [rows] = await pool.query(`${USER_SELECT} ORDER BY u.full_name, u.id`);
  return Promise.all(rows.map(async (u) => serializeUser(u, await grantsOf(pool, u.id))));
}

/** forUpdate: inside a transaction, read the user and grants with locking (current) reads. */
async function getUser(pool, publicId, { forUpdate = false } = {}) {
  const u = await findUser(pool, publicId, { forUpdate });
  return serializeUser(u, await grantsOf(pool, u.id, { forUpdate }));
}

/**
 * Create an admin user with a temporary password (AS9): password_changed_at stays NULL,
 * so the user must change it at first login. Also used by the create-admin CLI for the
 * first super_admin (with mustChangePassword false, since that person chose it).
 */
async function createUser(pool, { ctx, email, name, role, password: plain, businesses = [], mustChangePassword = true }) {
  const problems = password.checkPasswordPolicy(plain, { email });
  if (problems.length) throw policyError(problems, 'temporaryPassword');
  const hash = await password.hashPassword(plain);
  const publicId = randomUUID();
  return withTransaction(pool, async (conn) => {
    const grants = await resolveGrants(conn, role, businesses);
    const [[exists]] = await conn.query('SELECT COUNT(*) AS n FROM admin_users WHERE email = ?', [email]);
    if (Number(exists.n) > 0) throw new AppError(409, 'EMAIL_EXISTS', 'A user with this email already exists');
    const [res] = await conn.query(
      `INSERT INTO admin_users (public_id, email, full_name, password_hash, role_id, password_changed_at, created_by)
       VALUES (?, ?, ?, ?, ?, ${mustChangePassword ? 'NULL' : 'NOW(3)'}, ?)`,
      [publicId, email, name, hash, await roleIdFor(conn, role), ctx.adminId],
    );
    for (const g of grants) {
      await conn.query('INSERT INTO admin_business_access (admin_id, business_id, granted_by) VALUES (?, ?, ?)', [res.insertId, g.id, ctx.adminId]);
    }
    await recordAudit(conn, { ...ctx, action: 'user.created', entityType: 'admin_user', entityId: publicId, changes: { role, businesses: grants.map((g) => g.slug).sort() } });
    return getUser(conn, publicId);
  });
}

/** PATCH /users/:id. No self-demotion or self-deactivation. Role change or deactivation revokes sessions. */
async function updateUser(pool, { ctx, actorPublicId, publicId, changes }) {
  return withTransaction(pool, async (conn) => {
    const u = await findUser(conn, publicId, { forUpdate: true });
    const self = publicId === actorPublicId;
    if (self && ((changes.role && changes.role !== u.role_code) || changes.isActive === false)) {
      throw new AppError(409, 'SELF_MODIFICATION_FORBIDDEN', 'You cannot change your own role or deactivate yourself');
    }
    const sets = [];
    const params = [];
    const audit = {};
    let revoke = false;
    if (changes.name !== undefined && changes.name !== u.full_name) {
      sets.push('full_name = ?'), params.push(changes.name), (audit.nameChanged = true);
    }
    if (changes.role !== undefined && changes.role !== u.role_code) {
      if (changes.role === 'super_admin') await conn.query('DELETE FROM admin_business_access WHERE admin_id = ?', [u.id]);
      sets.push('role_id = ?'), params.push(await roleIdFor(conn, changes.role));
      audit.role = { from: u.role_code, to: changes.role };
      revoke = true;
    }
    if (changes.isActive !== undefined && changes.isActive !== Boolean(u.is_active)) {
      sets.push('is_active = ?'), params.push(changes.isActive);
      audit.isActive = { from: Boolean(u.is_active), to: changes.isActive };
      if (!changes.isActive) revoke = true;
    }
    if (sets.length) {
      await conn.query(`UPDATE admin_users SET ${sets.join(', ')} WHERE id = ?`, [...params, u.id]);
      if (revoke) audit.sessionsRevoked = await revokeAllForAdmin(conn, u.id);
      if (audit.isActive && !changes.isActive) {
        // A1 (decision pending): deactivation does NOT unassign. The audit row records how many
        // open enquiries stay assigned, so staff can reassign them (GET /enquiries?assignedTo=<id>).
        const [[{ n }]] = await conn.query(
          `SELECT COUNT(*) AS n FROM enquiries e JOIN enquiry_statuses s ON s.id = e.status_id
           WHERE e.assigned_admin_id = ? AND e.deleted_at IS NULL AND s.is_terminal = FALSE`,
          [u.id],
        );
        audit.openAssignedEnquiries = Number(n);
      }
      const action = changes.isActive === false && audit.isActive ? 'user.deactivated' : 'user.updated';
      await recordAudit(conn, { ...ctx, action, entityType: 'admin_user', entityId: publicId, changes: audit });
    }
    // Locking re-read under the row lock already held: on TiDB a plain read would return the
    // transaction's start snapshot and miss changes committed while this request waited.
    return getUser(conn, publicId, { forUpdate: true });
  });
}

/** PUT /users/:id/businesses: replace company grants. Applies from the user's next request. */
async function setGrants(pool, { ctx, publicId, businesses }) {
  return withTransaction(pool, async (conn) => {
    const u = await findUser(conn, publicId, { forUpdate: true });
    const grants = await resolveGrants(conn, u.role_code, businesses);
    // Locking (current) reads under the user-row lock held above: the audited "before" list and
    // the response reflect grants committed while this request waited (TiDB plain reads would
    // return the transaction's start snapshot).
    const before = await grantsOf(conn, u.id, { forUpdate: true });
    await conn.query('DELETE FROM admin_business_access WHERE admin_id = ?', [u.id]);
    for (const g of grants) {
      await conn.query('INSERT INTO admin_business_access (admin_id, business_id, granted_by) VALUES (?, ?, ?)', [u.id, g.id, ctx.adminId]);
    }
    const after = grants.map((g) => g.slug).sort();
    await recordAudit(conn, { ...ctx, action: 'user.grants_changed', entityType: 'admin_user', entityId: publicId, changes: { from: [...before].sort(), to: after } });
    return getUser(conn, publicId, { forUpdate: true });
  });
}

module.exports = { listUsers, getUser, createUser, updateUser, setGrants };
