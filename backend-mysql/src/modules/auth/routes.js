'use strict';

const express = require('express');
const { validate, z, email } = require('../../lib/validation');
const { recordAudit, auditContext } = require('../audit/repository');
const { loadPermissions, loadScope } = require('./access');
const sessions = require('./sessions');
const service = require('./service');

function cookieOptions(cookieName) {
  const secure = cookieName.startsWith('__Host-');
  return { httpOnly: true, secure, sameSite: 'strict', path: '/' };
}

function profile(admin, permissions, scope, csrfToken) {
  return {
    user: { id: admin.publicId, email: admin.email, name: admin.name, role: admin.role, mustChangePassword: admin.mustChangePassword },
    permissions: [...permissions],
    businesses: scope.businesses.map((b) => ({ slug: b.slug, name: b.name })),
    csrfToken,
  };
}

const loginBody = z.object({ email, password: z.string().min(1).max(128) }).strict();
const changeBody = z.object({ currentPassword: z.string().min(1).max(128), newPassword: z.string().min(1).max(128) }).strict();

/** Public part: POST /auth/login (no session yet). */
function loginRouter({ pool, cookieName, loginLimiter }) {
  const router = express.Router();
  router.post('/auth/login', loginLimiter, validate({ body: loginBody }), async (req, res) => {
    const { email: mail, password } = req.valid.body;
    const { token, csrfToken } = await service.login(pool, { email: mail, password, ip: req.ip, userAgent: req.get('user-agent'), requestId: req.id });
    const s = await sessions.findSession(pool, token);
    const admin = { id: s.admin_id, publicId: s.public_id, email: s.email, name: s.full_name, role: s.role_code, mustChangePassword: s.password_changed_at === null };
    const permissions = await loadPermissions(pool, s.role_id);
    const scope = await loadScope(pool, { adminId: s.admin_id, roleCode: s.role_code });
    res.cookie(cookieName, token, { ...cookieOptions(cookieName), maxAge: sessions.ABSOLUTE_S * 1000 });
    res.json({ success: true, data: profile(admin, permissions, scope, csrfToken) });
  });
  return router;
}

/** Authenticated part. */
function sessionRouter({ pool, cookieName }) {
  const router = express.Router();

  router.get('/auth/me', (req, res) => {
    res.json({ success: true, data: profile(req.admin, req.permissions, req.scope, req.session.csrf) });
  });

  router.post('/auth/logout', async (req, res) => {
    await sessions.revokeSession(pool, req.session.id);
    await recordAudit(pool, { ...auditContext(req), action: 'auth.logout', entityType: 'admin_user', entityId: req.admin.publicId });
    res.clearCookie(cookieName, cookieOptions(cookieName));
    res.json({ success: true });
  });

  router.post('/auth/logout-all', async (req, res) => {
    const revoked = await sessions.revokeAllForAdmin(pool, req.admin.id);
    await recordAudit(pool, { ...auditContext(req), action: 'auth.logout_all', entityType: 'admin_user', entityId: req.admin.publicId, changes: { sessionsRevoked: revoked } });
    res.clearCookie(cookieName, cookieOptions(cookieName));
    res.json({ success: true });
  });

  router.post('/auth/change-password', validate({ body: changeBody }), async (req, res) => {
    await service.changePassword(pool, {
      admin: req.admin,
      sessionId: req.session.id,
      currentPassword: req.valid.body.currentPassword,
      newPassword: req.valid.body.newPassword,
      ip: req.ip,
      requestId: req.id,
    });
    res.json({ success: true });
  });

  return router;
}

module.exports = { loginRouter, sessionRouter, cookieOptions };
