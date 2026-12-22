'use strict';

const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const { ENQUIRY_LIMITS, codePointLength } = require('../../config/limits');
const { withTransaction } = require('../../lib/db');
const { AppError } = require('../../lib/errors');
const { findActiveByExactName } = require('../businesses/repository');
const sms = require('../sms/repository');

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const TEN_DIGITS = /^[0-9]{10}$/;
// All ten digits the same (0000000000, 9999999999, ...): never a real mobile number.
const REPEATED_DIGIT = /^([0-9])\1{9}$/;
const NAME_MIN = 2;

/** Field messages. The website forms show these under the field (frontend/src/lib/enquiryValidation.js). */
const MESSAGES = Object.freeze({
  nameRequired: 'Name is required',
  nameTooShort: `Name must be at least ${NAME_MIN} characters`,
  controlChars: 'Control characters are not allowed',
  mobileRequired: 'Mobile is required',
  mobileFormat: 'Mobile must be exactly 10 digits',
  mobileInvalid: 'Enter a valid mobile number',
  emailRequired: 'Email is required',
  emailInvalid: 'Enter a valid email address',
  messageRequired: 'Message is required',
  notString: 'Must be a string',
  tooLong: (max) => `Must be at most ${max} characters`,
});

/** One issue per field: the first failing rule wins, so the visitor sees one clear message. */
const firstFailing = (rules) => (value, ctx) => {
  for (const [failed, message] of rules) {
    if (failed(value)) {
      ctx.addIssue({ code: 'custom', message });
      return;
    }
  }
};

/** Required text: absent or null → "<Field> is required"; other non-strings → "Must be a string". */
const requiredString = (requiredMessage) =>
  z.string({ error: (iss) => (iss.input == null ? requiredMessage : MESSAGES.notString) });

/** Optional text: absent, null, empty or whitespace-only all mean "not supplied" (stored as NULL). */
const optionalString = () =>
  z
    .union([z.string(), z.null()], { error: MESSAGES.notString })
    .optional()
    .transform((v) => (v == null ? null : v.trim() || null));

/**
 * Public enquiry body (§4.8, AS1 final limits, AS4), with the Phase 8 field rules:
 * name 2–100, mobile exactly 10 digits and not one repeated digit, email required,
 * subject optional (≤150), message required (≤2000). Unknown fields are stripped,
 * not rejected (§4.4), so both website forms and older API clients keep working.
 */
const enquiryBody = z.object({
  name: requiredString(MESSAGES.nameRequired)
    .transform((v) => v.trim())
    .superRefine(
      firstFailing([
        [(v) => v.length === 0, MESSAGES.nameRequired],
        [(v) => CONTROL_CHARS.test(v), MESSAGES.controlChars],
        [(v) => codePointLength(v) < NAME_MIN, MESSAGES.nameTooShort],
        [(v) => codePointLength(v) > ENQUIRY_LIMITS.name, MESSAGES.tooLong(ENQUIRY_LIMITS.name)],
      ]),
    ),
  // Digits only, never trimmed or reformatted: spaces, letters, "+91" and other symbols are
  // rejected (BL2). No starting-digit rule (D4).
  mobile: requiredString(MESSAGES.mobileRequired).superRefine(
    firstFailing([
      [(v) => v.length === 0, MESSAGES.mobileRequired],
      [(v) => !TEN_DIGITS.test(v), MESSAGES.mobileFormat],
      [(v) => REPEATED_DIGIT.test(v), MESSAGES.mobileInvalid],
    ]),
  ),
  // Required. Trimmed and lower-cased; at most 254; the browser's type=email format (AS2).
  email: requiredString(MESSAGES.emailRequired)
    .transform((v) => v.trim().toLowerCase())
    .superRefine(
      firstFailing([
        [(v) => v.length === 0, MESSAGES.emailRequired],
        [(v) => codePointLength(v) > ENQUIRY_LIMITS.email, MESSAGES.tooLong(ENQUIRY_LIMITS.email)],
        [(v) => !z.regexes.html5Email.test(v), MESSAGES.emailInvalid],
      ]),
    ),
  // "" or absent → Unassigned. Otherwise exact, case-sensitive active business name (AS4),
  // checked against the database in submitEnquiry; anything else is 400 "Unknown interest".
  interest: optionalString(),
  subject: optionalString().superRefine(
    firstFailing([[(v) => v !== null && codePointLength(v) > ENQUIRY_LIMITS.subject, MESSAGES.tooLong(ENQUIRY_LIMITS.subject)]]),
  ),
  message: requiredString(MESSAGES.messageRequired)
    .transform((v) => v.trim())
    .superRefine(
      firstFailing([
        [(v) => v.length === 0, MESSAGES.messageRequired],
        [(v) => codePointLength(v) > ENQUIRY_LIMITS.message, MESSAGES.tooLong(ENQUIRY_LIMITS.message)],
      ]),
    ),
});

function unknownInterest() {
  const err = new AppError(400, 'VALIDATION', 'Validation failed');
  err.errors = [{ field: 'interest', message: 'Unknown interest' }];
  return err;
}

/**
 * An identical enquiry (same name, mobile, email, business, subject and message, compared
 * exactly) received within this window is treated as a resubmission of the first one
 * (finding B4). It matches the public rate-limit window.
 */
const DUPLICATE_WINDOW_MINUTES = 10;

/**
 * Finding B4. If the database stops answering, the request ends with 503 after the database
 * deadline (src/lib/db.js) and its connection is destroyed, so an uncommitted enquiry is
 * rolled back. Only a COMMIT that was already on its way can still complete; the visitor then
 * sees an error although the enquiry was saved, and usually sends it again. That resubmission
 * finds the saved enquiry here and gets its id back (201, same shape) instead of creating a
 * duplicate and a second SMS. Not locked: two identical requests within milliseconds of each
 * other can still both be saved, which a person resubmitting after an error never does.
 */
async function findRecentDuplicate(conn, input, businessId) {
  const [rows] = await conn.query(
    `SELECT public_id, created_at FROM enquiries
      WHERE mobile = ?
        AND email COLLATE utf8mb4_0900_bin = ?
        AND full_name COLLATE utf8mb4_0900_bin = ?
        AND message COLLATE utf8mb4_0900_bin = ?
        AND subject COLLATE utf8mb4_0900_bin <=> ?
        AND business_id <=> ?
        AND deleted_at IS NULL
        AND created_at >= NOW(3) - INTERVAL ${DUPLICATE_WINDOW_MINUTES} MINUTE
      ORDER BY id DESC
      LIMIT 1`,
    [input.mobile, input.email, input.name, input.message, input.subject, businessId],
  );
  return rows[0] || null;
}

/**
 * §4.4: one transaction inserts the enquiry (status new) and its outbox row
 * (pending, or skipped/no_api_key or skipped/sms_disabled). Nothing after the commit can fail
 * the submission. A resubmission of a recent identical enquiry returns that enquiry with
 * `duplicate: true` and `smsId: null` (nothing is written).
 */
async function submitEnquiry(pool, { input, smsEnabled, smsSkipReason }) {
  return withTransaction(pool, async (conn) => {
    let businessId = null;
    if (input.interest !== null) {
      const business = await findActiveByExactName(conn, input.interest);
      if (!business) throw unknownInterest();
      businessId = business.id;
    }
    const existing = await findRecentDuplicate(conn, input, businessId);
    if (existing) {
      return { publicId: existing.public_id, createdAt: existing.created_at, smsId: null, businessId, duplicate: true };
    }
    const publicId = randomUUID();
    const [res] = await conn.query(
      `INSERT INTO enquiries (public_id, business_id, full_name, mobile, email, subject, message)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [publicId, businessId, input.name, input.mobile, input.email, input.subject, input.message],
    );
    const smsId = await sms.insertOutboxRow(conn, { enquiryId: res.insertId, trigger: 'submission', enabled: smsEnabled, skipReason: smsSkipReason || undefined });
    const [[{ created_at: createdAt }]] = await conn.query('SELECT created_at FROM enquiries WHERE id = ?', [res.insertId]);
    return { publicId, createdAt, smsId, businessId, duplicate: false };
  });
}

module.exports = { enquiryBody, submitEnquiry, MESSAGES, DUPLICATE_WINDOW_MINUTES };
