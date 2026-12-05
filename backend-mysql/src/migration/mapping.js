'use strict';

const { createHash, createHmac, randomBytes } = require('node:crypto');
const { z } = require('zod');
const { ENQUIRY_LIMITS, codePointLength } = require('../config/limits');
const { flag } = require('../lib/db');
const { changedAt } = require('./source');

const LEGACY_ID = /^[0-9a-f]{24}$/;
const MOBILE = /^[0-9]{10}$/; // D4, no trimming
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Columns copied from the source. Nothing else on an existing row is ever touched. */
const SOURCE_COLUMNS = Object.freeze(['business_id', 'full_name', 'mobile', 'email', 'subject', 'message', 'created_at']);

/** Content hash of the source-derived columns, used for "unchanged" detection and verification. */
function rowHash(row) {
  const values = SOURCE_COLUMNS.map((c) => (c === 'created_at' ? new Date(row[c]).getTime() : row[c] === undefined ? null : row[c]));
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function validDate(value) {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

/**
 * Builds the mapper for one run (design §10.4, §1.9).
 *
 * Mapping: _id → legacy_mongo_id, name → full_name, mobile, email/subject/message,
 * interest → business (trimmed, exact, case-sensitive, active business; empty → Unassigned),
 * createdAt → created_at (UTC), updatedAt → updated_at. Status is always `new` (D2) and
 * no SMS row is created.
 *
 * Normalization, reported in totals (never silent): surrounding whitespace is trimmed (as
 * the API does for new enquiries) and empty/blank optional values become NULL. Nothing is
 * ever truncated: a value over its limit fails the record (AS1, AS13).
 *
 * Problems carry only a field name and a code, never a value. Unknown interests are grouped
 * by a keyed hash whose key exists only for the duration of the run.
 */
function createMapper({ businesses, limits = ENQUIRY_LIMITS }) {
  const byName = new Map(businesses.filter((b) => flag(b.is_active)).map((b) => [b.name, b]));
  const key = randomBytes(32);
  const keyed = (value) => createHmac('sha256', key).update(value).digest('hex').slice(0, 16);

  return function mapDoc(doc) {
    const problems = [];
    const oversized = [];
    const trimmed = [];
    const blanked = [];
    const problem = (field, code) => problems.push({ field, code });

    const text = (field) => {
      const value = doc[field];
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') {
        problem(field, 'not_text');
        return null;
      }
      const t = value.trim();
      if (t === '') {
        if (value !== '') blanked.push(field);
        return null;
      }
      if (t !== value) trimmed.push(field);
      return t;
    };
    const length = (field, value, limit, code) => {
      if (value === null) return;
      const n = codePointLength(value);
      if (n > limit) {
        problem(field, code);
        oversized.push({ field, length: n, limit, provisional: field !== 'email' && limits.provisional === true });
      }
    };

    const legacyId = typeof doc._id === 'string' && LEGACY_ID.test(doc._id) ? doc._id : null;
    if (!legacyId) problem('_id', 'invalid_id');

    const name = text('name');
    if (name === null && !problems.some((p) => p.field === 'name')) problem('name', 'missing');
    if (name !== null && CONTROL_CHARS.test(name)) problem('name', 'control_chars');
    length('name', name, limits.name, 'too_long');

    const mobile = doc.mobile;
    if (mobile === undefined || mobile === null || mobile === '') problem('mobile', 'missing');
    else if (typeof mobile !== 'string' || !MOBILE.test(mobile)) problem('mobile', 'invalid');

    const email = text('email');
    if (email !== null) {
      if (codePointLength(email) > limits.email) length('email', email, limits.email, 'too_long');
      else if (!z.regexes.html5Email.test(email)) problem('email', 'invalid'); // AS2
    }

    const subject = text('subject');
    length('subject', subject, limits.subject, 'too_long');
    const message = text('message');
    length('message', message, limits.message, 'too_long');

    const interest = text('interest');
    let businessId = null;
    let interestKey = null;
    if (interest !== null) {
      const business = byName.get(interest);
      if (business) businessId = business.id;
      else {
        problem('interest', 'unknown');
        interestKey = keyed(interest);
      }
    }

    const createdAt = validDate(doc.createdAt) ? doc.createdAt : null;
    if (!createdAt) problem('createdAt', 'invalid');
    const updatedAt = validDate(doc.updatedAt) ? doc.updatedAt : createdAt;

    const row = {
      legacy_mongo_id: legacyId,
      business_id: businessId,
      full_name: name,
      mobile: typeof mobile === 'string' ? mobile : null,
      email,
      subject,
      message,
      created_at: createdAt,
      updated_at: updatedAt,
    };
    // Probable-duplicate fingerprint: same person, same text, same interest. Keyed hash only.
    const fingerprint =
      name !== null && typeof mobile === 'string'
        ? keyed([mobile, name.toLowerCase(), message || '', interest || ''].join('\u0000'))
        : null;

    return { legacyId, row, problems, oversized, trimmed, blanked, interestKey, fingerprint, changedAt: changedAt(doc) };
  };
}

module.exports = { createMapper, rowHash, SOURCE_COLUMNS, LEGACY_ID };
