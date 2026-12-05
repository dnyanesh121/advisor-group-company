'use strict';

const { rateLimit } = require('express-rate-limit');
const { SECURITY } = require('../config/security');

function tooMany(message) {
  return (req, res, next, options) =>
    res.status(options.statusCode).json({ success: false, message, requestId: req.id });
}

/** Admin login: 10 attempts / 15 min / IP (AS8). In-memory store: one instance per process. */
function loginLimiter() {
  const { windowMs, max } = SECURITY.rateLimits.adminLogin;
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: tooMany('Too many login attempts. Please try again later.'),
  });
}

/** Admin APIs: 300 requests / 15 min / authenticated session (AS8). */
function adminApiLimiter() {
  const { windowMs, max } = SECURITY.rateLimits.adminApi;
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.session.id,
    handler: tooMany('Too many requests. Please try again later.'),
  });
}

module.exports = { loginLimiter, adminApiLimiter };
