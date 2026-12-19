'use strict';

const express = require('express');
const { SECURITY } = require('../config/security');
const { publicCors } = require('../middlewares/publicCors');
const { jsonOnly } = require('../middlewares/session');
const { publicEnquiryLimiter } = require('../middlewares/rateLimiters');
const { validate } = require('../lib/validation');
const { enquiryBody, submitEnquiry } = require('../modules/enquiries/submission');

/** Legacy path used by both website forms, and its versioned alias (§4.3). Same handler. */
const ENQUIRY_PATHS = ['/api/contact', '/api/v1/enquiries'];

/**
 * Public enquiry submission. Pipeline: CORS allow-list → rate limit (5 / 10 min / IP, shared
 * by both paths) → JSON only → 16 kB body (provisional, §4.8) → validation → one transaction.
 * Response is 201 { success, data: { id, createdAt } } with no PII echo (AS3). The SMS is
 * dispatched after the response; its outcome never affects the submission (BL5, D5).
 */
function publicRouter({ env, pool, logger, sms }) {
  const router = express.Router();
  const cors = publicCors(env.CORS_PUBLIC_ORIGINS);
  const limiter = publicEnquiryLimiter(logger);
  const body = express.json({ limit: SECURITY.bodyLimits.public, strict: true });

  for (const path of ENQUIRY_PATHS) {
    router
      .route(path)
      .options(cors)
      .post(cors, limiter, jsonOnly(), body, validate({ body: enquiryBody }), async (req, res) => {
        const result = await submitEnquiry(pool, { input: req.valid.body, smsEnabled: sms.enabled, smsSkipReason: sms.skipReason });
        res.status(201).json({ success: true, data: { id: result.publicId, createdAt: result.createdAt } });
        if (result.duplicate) {
          logger.info({ reqId: req.id, enquiryId: result.publicId }, 'enquiry resubmitted: identical recent enquiry returned, nothing saved');
          return;
        }
        logger.info({ reqId: req.id, enquiryId: result.publicId, assigned: result.businessId !== null }, 'enquiry received');
        if (sms.enabled) sms.dispatchSoon(result.smsId);
      });
  }
  return router;
}

module.exports = { publicRouter, ENQUIRY_PATHS };
