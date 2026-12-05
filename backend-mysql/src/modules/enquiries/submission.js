'use strict';

const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const { ENQUIRY_LIMITS, codePointLength } = require('../../config/limits');
const { withTransaction } = require('../../lib/db');
const { AppError } = require('../../lib/errors');
const { findActiveByExactName } = require('../businesses/repository');
const sms = require('../sms/repository');

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const maxChars = (max) => [(v) => v === null || codePointLength(v) <= max, `Must be at most ${max} characters`];

/** Optional text: absent, null, empty or whitespace-only all mean "not supplied" (stored as NULL). */
const optionalString = () =>
  z
    .union([z.string(), z.null()], { error: 'Must be a string' })
    .optional()
    .transform((v) => (v == null ? null : v.trim() || null));
const optionalText = (max) => optionalString().refine(...maxChars(max));

/**
 * Public enquiry body (§4.8, D4, AS1 final limits, AS2, AS4). Unknown fields are stripped,
 * not rejected (§4.4), so both website forms and older API clients keep working.
 */
const enquiryBody = z.object({
  name: z
    .string({ error: (iss) => (iss.input === undefined ? 'Name is required' : 'Must be a string') })
    .transform((v) => v.trim())
    .refine((v) => v.length > 0, 'Name is required')
    .refine((v) => !CONTROL_CHARS.test(v), 'Control characters are not allowed')
    .refine(...maxChars(ENQUIRY_LIMITS.name)),
  // Exactly 10 digits, no starting-digit rule, no trimming (BL2, D4).
  mobile: z
    .string({ error: (iss) => (iss.input === undefined ? 'Mobile is required' : 'Must be a string') })
    .regex(/^[0-9]{10}$/, 'Mobile must be exactly 10 digits'),
  // Optional. If supplied: trimmed, lower-cased, at most 254, and no stricter than the
  // browser's type=email check, which both forms already apply (AS2).
  email: optionalText(ENQUIRY_LIMITS.email)
    .transform((v) => (v === null ? null : v.toLowerCase()))
    .refine((v) => v === null || z.regexes.html5Email.test(v), 'Invalid email'),
  // "" or absent → Unassigned. Otherwise exact, case-sensitive business name (AS4);
  // anything else, of any length, is the approved 400 "Unknown interest" (D4).
  interest: optionalString(),
  subject: optionalText(ENQUIRY_LIMITS.subject),
  message: optionalText(ENQUIRY_LIMITS.message),
});

function unknownInterest() {
  const err = new AppError(400, 'VALIDATION', 'Validation failed');
  err.errors = [{ field: 'interest', message: 'Unknown interest' }];
  return err;
}

/**
 * §4.4: one transaction inserts the enquiry (status new) and its outbox row
 * (pending, or skipped/no_api_key). Nothing after the commit can fail the submission.
 */
async function submitEnquiry(pool, { input, smsEnabled }) {
  return withTransaction(pool, async (conn) => {
    let businessId = null;
    if (input.interest !== null) {
      const business = await findActiveByExactName(conn, input.interest);
      if (!business) throw unknownInterest();
      businessId = business.id;
    }
    const publicId = randomUUID();
    const [res] = await conn.query(
      `INSERT INTO enquiries (public_id, business_id, full_name, mobile, email, subject, message)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [publicId, businessId, input.name, input.mobile, input.email, input.subject, input.message],
    );
    const smsId = await sms.insertOutboxRow(conn, { enquiryId: res.insertId, trigger: 'submission', enabled: smsEnabled });
    const [[{ created_at: createdAt }]] = await conn.query('SELECT created_at FROM enquiries WHERE id = ?', [res.insertId]);
    return { publicId, createdAt, smsId, businessId };
  });
}

module.exports = { enquiryBody, submitEnquiry };
