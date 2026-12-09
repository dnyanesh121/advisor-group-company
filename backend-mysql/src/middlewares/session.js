'use strict';

const crypto = require('node:crypto');
const { parseCookies } = require('../lib/cookies');
const { flag } = require('../lib/db');
const sessions = require('../modules/auth/sessions');
const { loadPermissions, loadScope } = require('../modules/auth/access');

const unauthorized = (res, req) =>
  res.status(401).json({ success: false, message: 'Authentication required', requestId: req.id });

/**
 * Deny-by-default authentication for the admin API. Checks the session row on every
 * request (revocation, 30 min idle, 8 h absolute, active user), then loads role
 * permissions and company scope fresh from the database.
 */
function requireAuth({ pool, cookieName }) {
  return async (req, res, next) => {
    const token = parseCookies(req.headers.cookie)[cookieName];
    const s = token ? await sessions.findSession(pool, token) : null;
    if (!s) return unauthorized(res, req);
    if (flag(s.absolute_expired) || flag(s.idle_expired) || !flag(s.is_active)) {
      await sessions.revokeSession(pool, s.id);
      return unauthorized(res, req);
    }
    if (flag(s.needs_touch)) await sessions.touchSession(pool, s.id);

    req.session = { id: s.id, csrf: s.data.csrf }; // mysql2 returns JSON columns already parsed
    req.admin = {
      id: s.admin_id,
      publicId: s.public_id,
      email: s.email,
      name: s.full_name,
      roleId: s.role_id,
      role: s.role_code,
      mustChangePassword: s.password_changed_at === null,
    };
    req.permissions = new Set(await loadPermissions(pool, s.role_id));
    req.scope = await loadScope(pool, { adminId: s.admin_id, roleCode: s.role_code });
    return next();
  };
}

/** Temporary password gate (AS9): only these routes work until the password is changed. */
const TEMP_PASSWORD_ALLOWED = new Set(['GET /auth/me', 'POST /auth/change-password', 'POST /auth/logout']);
function requirePasswordCurrent() {
  return (req, res, next) => {
    if (!req.admin.mustChangePassword || TEMP_PASSWORD_ALLOWED.has(`${req.method} ${req.path}`)) return next();
    return res.status(403).json({
      success: false,
      code: 'PASSWORD_CHANGE_REQUIRED',
      message: 'You must change your temporary password first',
      requestId: req.id,
    });
  };
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Synchronizer-token CSRF check on every non-GET admin request (design §5.3). */
function csrf() {
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const sent = req.get('x-csrf-token');
    if (sent && safeEqual(sent, req.session.csrf)) return next();
    return res.status(403).json({ success: false, code: 'CSRF_INVALID', message: 'Invalid CSRF token', requestId: req.id });
  };
}

/** A present Origin must be allowlisted (empty in this phase). Clients without Origin are allowed. */
function originCheck(allowed) {
  return (req, res, next) => {
    const origin = req.get('origin');
    if (!origin || allowed.includes(origin)) return next();
    return res.status(403).json({ success: false, code: 'ORIGIN_NOT_ALLOWED', message: 'Origin not allowed', requestId: req.id });
  };
}

/** JSON-only request bodies for the admin API. */
function jsonOnly() {
  return (req, res, next) => {
    const hasBody = Number(req.get('content-length') || 0) > 0 || req.get('transfer-encoding') !== undefined;
    if (!hasBody || req.is('application/json')) return next();
    return res.status(415).json({ success: false, message: 'Content-Type must be application/json', requestId: req.id });
  };
}

function requirePermission(...codes) {
  return (req, res, next) => {
    if (codes.every((c) => req.permissions.has(c))) return next();
    return res.status(403).json({ success: false, code: 'FORBIDDEN', message: 'Insufficient permissions', requestId: req.id });
  };
}

module.exports = { requireAuth, requirePasswordCurrent, csrf, originCheck, jsonOnly, requirePermission, safeEqual };
