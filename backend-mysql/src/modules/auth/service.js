'use strict';

const { AppError } = require('../../lib/errors');
const { withTransaction, flag } = require('../../lib/db');
const { SECURITY } = require('../../config/security');
const password = require('../../lib/password');
const { recordAudit } = require('../audit/repository');
const sessions = require('./sessions');

const LOCK_S = SECURITY.lockout.durationMs / 1000;
const INVALID = () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');

/**
 * Per-source lock (A4): failed attempts for this email from this IP address within the lockout
 * window, counted only after the last successful login from the same address. NULL addresses
 * (none known) form one source of their own (null-safe <=>).
 */
async function sourceLocked(db, { email, ip }) {
  const [[{ n }]] = await db.query(
    `SELECT COUNT(*) AS n FROM login_attempts
     WHERE email = ? AND ip_address <=> INET6_ATON(?) AND succeeded = FALSE
       AND attempted_at > NOW(3) - INTERVAL ? SECOND
       AND attempted_at > COALESCE(
         (SELECT MAX(s.attempted_at) FROM login_attempts s
          WHERE s.email = ? AND s.ip_address <=> INET6_ATON(?) AND s.succeeded = TRUE),
         '1000-01-01')`,
    [email, ip, LOCK_S, email, ip],
  );
  return Number(n) >= SECURITY.lockout.failedAttempts;
}

async function recordAttempt(db, { email, ip, succeeded }) {
  await db.query('INSERT INTO login_attempts (email, ip_address, succeeded) VALUES (?, INET6_ATON(?), ?)', [
    email,
    ip,
    succeeded,
  ]);
}

/**
 * Login (design §4.7, AS8, AS9). Every attempt is recorded in login_attempts and the
 * audit log. Unknown or inactive accounts get the same 401 as a wrong password, after a
 * dummy hash verification so timing does not reveal which emails exist.
 */
async function login(pool, { email, password: plain, ip, userAgent, requestId }) {
  const ctx = { ip, requestId };
  // Checked first and for every email, known or not, so the response cannot reveal accounts.
  const blockedSource = await sourceLocked(pool, { email, ip });
  const [rows] = await pool.query(
    `SELECT id, public_id, email, password_hash, is_active, locked_until > NOW(3) AS locked
     FROM admin_users WHERE email = ?`,
    [email],
  );
  const user = rows[0];

  if (!user || !flag(user.is_active)) {
    await password.verifyDummy(plain);
    await recordAttempt(pool, { email, ip, succeeded: false });
    await recordAudit(pool, {
      ...ctx,
      adminId: user ? user.id : null,
      action: 'auth.login_failed',
      entityType: 'admin_user',
      entityId: user ? user.public_id : null,
      changes: { reason: user ? 'inactive' : 'unknown_account' },
    });
    throw INVALID();
  }

  if (blockedSource) {
    // Same response and hash work as any failure. Does not count toward the account-wide lock,
    // so one address can add at most failedAttempts failures per window to the account counter.
    await password.verifyDummy(plain);
    await recordAttempt(pool, { email, ip, succeeded: false });
    await recordAudit(pool, { ...ctx, adminId: user.id, action: 'auth.login_failed', entityType: 'admin_user', entityId: user.public_id, changes: { reason: 'source_locked' } });
    throw INVALID();
  }

  if (flag(user.locked)) {
    // Same response and the same password-hash work as an unknown account, so a locked account
    // cannot be told apart from a non-existent one. The real reason is kept in the audit log.
    await password.verifyDummy(plain);
    await recordAttempt(pool, { email, ip, succeeded: false });
    await recordAudit(pool, { ...ctx, adminId: user.id, action: 'auth.login_failed', entityType: 'admin_user', entityId: user.public_id, changes: { reason: 'locked' } });
    throw INVALID();
  }

  const ok = await password.verifyPassword(user.password_hash, plain);
  if (!ok) {
    await withTransaction(pool, async (conn) => {
      const [[fresh]] = await conn.query('SELECT failed_login_count FROM admin_users WHERE id = ? FOR UPDATE', [user.id]);
      const count = fresh.failed_login_count + 1;
      const lockNow = count >= SECURITY.lockout.accountFailedAttempts;
      await conn.query(
        `UPDATE admin_users SET failed_login_count = ?, locked_until = ${lockNow ? 'NOW(3) + INTERVAL ? SECOND' : 'locked_until'} WHERE id = ?`,
        lockNow ? [0, LOCK_S, user.id] : [count, user.id],
      );
      await recordAttempt(conn, { email, ip, succeeded: false });
      await recordAudit(conn, { ...ctx, adminId: user.id, action: 'auth.login_failed', entityType: 'admin_user', entityId: user.public_id, changes: { reason: 'wrong_password' } });
      if (lockNow) {
        await recordAudit(conn, { ...ctx, adminId: user.id, action: 'auth.locked', entityType: 'admin_user', entityId: user.public_id, changes: { scope: 'account', durationMinutes: LOCK_S / 60 } });
      } else if (await sourceLocked(conn, { email, ip })) {
        await recordAudit(conn, { ...ctx, adminId: user.id, action: 'auth.locked', entityType: 'admin_user', entityId: user.public_id, changes: { scope: 'source', durationMinutes: LOCK_S / 60 } });
      }
    });
    throw INVALID();
  }

  const newHash = password.needsRehash(user.password_hash) ? await password.hashPassword(plain) : null;
  return withTransaction(pool, async (conn) => {
    await conn.query(
      `UPDATE admin_users SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW(3)
       ${newHash ? ', password_hash = ?' : ''} WHERE id = ?`,
      newHash ? [newHash, user.id] : [user.id],
    );
    const session = await sessions.createSession(conn, { adminId: user.id, ip, userAgent });
    await recordAttempt(conn, { email, ip, succeeded: true });
    await recordAudit(conn, { ...ctx, adminId: user.id, action: 'auth.login_success', entityType: 'admin_user', entityId: user.public_id });
    return session;
  });
}

/** Change own password (AS9). Allowed with a temporary password. Revokes all other sessions. */
async function changePassword(pool, { admin, sessionId, currentPassword, newPassword, ip, requestId }) {
  const [[row]] = await pool.query('SELECT password_hash FROM admin_users WHERE id = ?', [admin.id]);
  if (!(await password.verifyPassword(row.password_hash, currentPassword))) {
    throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
  }
  const problems = password.checkPasswordPolicy(newPassword, { email: admin.email });
  if (newPassword === currentPassword) problems.push('New password must differ from the current password');
  if (problems.length) {
    const err = new AppError(400, 'PASSWORD_POLICY', 'Validation failed');
    err.errors = problems.map((message) => ({ field: 'newPassword', message }));
    throw err;
  }
  const hash = await password.hashPassword(newPassword);
  await withTransaction(pool, async (conn) => {
    await conn.query('UPDATE admin_users SET password_hash = ?, password_changed_at = NOW(3) WHERE id = ?', [hash, admin.id]);
    const revoked = await sessions.revokeAllForAdmin(conn, admin.id, { exceptId: sessionId });
    await recordAudit(conn, { adminId: admin.id, ip, requestId, action: 'auth.password_changed', entityType: 'admin_user', entityId: admin.publicId, changes: { otherSessionsRevoked: revoked } });
  });
}

module.exports = { login, changePassword };
