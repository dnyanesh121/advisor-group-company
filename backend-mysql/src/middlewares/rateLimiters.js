'use strict';

const crypto = require('node:crypto');
const { rateLimit } = require('express-rate-limit');
const { SECURITY } = require('../config/security');

/** Approved public 429 text (§4.13). */
const PUBLIC_LIMIT_MESSAGE =
  'Too many enquiries from your network. Please try again in a few minutes or call 1800-890-9195.';

// Per-process key: lets logs group 429s from one address without ever storing the IP.
const IP_HASH_KEY = crypto.randomBytes(32);
function hashIp(ip) {
  return crypto.createHmac('sha256', IP_HASH_KEY).update(String(ip)).digest('hex').slice(0, 16);
}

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

/**
 * Public enquiry: 5 requests / 10 min / IP (AS8). One instance is shared by
 * POST /api/contact and POST /api/v1/enquiries, so the alias does not double the budget.
 * Every 429 is logged for shared-IP monitoring: hashed IP and request id only, no form content.
 */
function publicEnquiryLimiter(logger) {
  const { windowMs, max } = SECURITY.rateLimits.publicEnquiry;
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res, next, options) => {
      logger.warn({ reqId: req.id, ipHash: hashIp(req.ip), path: req.path }, 'public enquiry rate limit exceeded');
      res.status(options.statusCode).json({ success: false, message: PUBLIC_LIMIT_MESSAGE, requestId: req.id });
    },
  });
}

/** CSV export: 10 exports / hour / user (AS8). Runs after authentication. */
function csvExportLimiter() {
  const { windowMs, max } = SECURITY.rateLimits.csvExport;
  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => String(req.admin.id),
    handler: tooMany('Export limit reached. Please try again later.'),
  });
}

module.exports = { loginLimiter, adminApiLimiter, publicEnquiryLimiter, csvExportLimiter, hashIp, PUBLIC_LIMIT_MESSAGE };
