'use strict';

const express = require('express');
const { SECURITY } = require('../config/security');
const { requireAuth, requirePasswordCurrent, csrf, originCheck, jsonOnly } = require('../middlewares/session');
const { loginLimiter, adminApiLimiter } = require('../middlewares/rateLimiters');
const { loginRouter, sessionRouter } = require('../modules/auth/routes');
const { enquiriesRouter } = require('../modules/enquiries/routes');
const { usersRouter } = require('../modules/admin-users/routes');
const { businessesRouter } = require('../modules/businesses/routes');
const { auditRouter } = require('../modules/audit/routes');

/**
 * /api/v1/admin. Pipeline (design §4.2): origin → JSON-only body → [login] →
 * auth (deny by default) → per-session rate limit → CSRF → temporary-password gate →
 * permission → company scope → handler.
 */
function adminRouter({ env, pool, logger, sms }) {
  const cookieName = env.SESSION_COOKIE_NAME;
  const router = express.Router();
  router.use(originCheck(env.CORS_ADMIN_ORIGINS));
  router.use(jsonOnly());
  router.use(express.json({ limit: SECURITY.bodyLimits.admin, strict: true }));

  router.use(loginRouter({ pool, cookieName, loginLimiter: loginLimiter() }));

  router.use(requireAuth({ pool, cookieName }));
  router.use(adminApiLimiter());
  router.use(csrf());
  router.use(requirePasswordCurrent());

  router.use(sessionRouter({ pool, cookieName }));
  router.use(enquiriesRouter({ pool, sms, logger }));
  router.use(usersRouter({ pool }));
  router.use(businessesRouter({ pool }));
  router.use(auditRouter({ pool }));

  // Authenticated but unknown admin path.
  router.use((req, res) => res.status(404).json({ success: false, message: 'Not found', requestId: req.id }));
  return router;
}

module.exports = { adminRouter };
