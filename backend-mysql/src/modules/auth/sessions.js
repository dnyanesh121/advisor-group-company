'use strict';

const crypto = require('node:crypto');
const { SECURITY } = require('../../config/security');

const ABSOLUTE_S = SECURITY.session.absoluteTimeoutMs / 1000;
const IDLE_S = SECURITY.session.idleTimeoutMs / 1000;
const TOUCH_S = SECURITY.session.idleRefreshThrottleMs / 1000;

/** 256-bit random token for the cookie. Only its SHA-256 hash is stored (design §5.3). */
function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function createSession(db, { adminId, ip, userAgent }) {
  const token = newToken();
  const csrfToken = newToken();
  await db.query(
    `INSERT INTO admin_sessions (id, admin_id, data, ip_address, user_agent, expires_at)
     VALUES (?, ?, ?, INET6_ATON(?), ?, NOW(3) + INTERVAL ? SECOND)`,
    [hashToken(token), adminId, JSON.stringify({ csrf: csrfToken }), ip, userAgent ? userAgent.slice(0, 255) : null, ABSOLUTE_S],
  );
  return { token, csrfToken };
}

/** Loads an unrevoked session and its user. Expiry is evaluated by the database clock. */
async function findSession(db, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const [rows] = await db.query(
    `SELECT s.id, s.data,
            s.expires_at <= NOW(3) AS absolute_expired,
            s.last_activity_at <= NOW(3) - INTERVAL ? SECOND AS idle_expired,
            s.last_activity_at <= NOW(3) - INTERVAL ? SECOND AS needs_touch,
            u.id AS admin_id, u.public_id, u.email, u.full_name, u.role_id, u.is_active,
            u.password_changed_at, r.code AS role_code
     FROM admin_sessions s
     JOIN admin_users u ON u.id = s.admin_id
     JOIN roles r ON r.id = u.role_id
     WHERE s.id = ? AND s.revoked_at IS NULL`,
    [IDLE_S, TOUCH_S, hashToken(token)],
  );
  return rows[0] || null;
}

/** Idle-refresh throttle: last_activity_at is updated at most once per minute (AS15). */
async function touchSession(db, id) {
  await db.query('UPDATE admin_sessions SET last_activity_at = NOW(3) WHERE id = ? AND revoked_at IS NULL', [id]);
}

async function revokeSession(db, id) {
  await db.query('UPDATE admin_sessions SET revoked_at = NOW(3) WHERE id = ? AND revoked_at IS NULL', [id]);
}

async function revokeAllForAdmin(db, adminId, { exceptId = null } = {}) {
  const [res] = await db.query(
    'UPDATE admin_sessions SET revoked_at = NOW(3) WHERE admin_id = ? AND revoked_at IS NULL AND id <> ?',
    [adminId, exceptId || ''],
  );
  return res.affectedRows;
}

/**
 * Session cleanup sweeper body (AS15). Marks idle- or absolute-expired sessions as
 * ended. Non-destructive: never deletes rows (P1, R6).
 */
async function endExpiredSessions(db) {
  const [res] = await db.query(
    `UPDATE admin_sessions SET revoked_at = NOW(3)
     WHERE revoked_at IS NULL AND (expires_at <= NOW(3) OR last_activity_at <= NOW(3) - INTERVAL ? SECOND)`,
    [IDLE_S],
  );
  return res.affectedRows;
}

module.exports = {
  newToken,
  hashToken,
  createSession,
  findSession,
  touchSession,
  revokeSession,
  revokeAllForAdmin,
  endExpiredSessions,
  ABSOLUTE_S,
};
