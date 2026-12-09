'use strict';

/**
 * Enquiry field limits: the ONE place the application reads them from.
 *
 * FINAL (AS1, approved): name 100, subject 150, message 2000 characters. MySQL starts fresh
 * with no historical MongoDB enquiries, so no legacy measurement (E13) is needed.
 * A change to these values needs an approved decision and, for name/subject/email, a
 * matching schema migration.
 *
 * Lengths are counted in Unicode code points, the same unit MySQL uses for CHAR_LENGTH and
 * VARCHAR(n) in utf8mb4, so an accepted value always fits its column.
 * tests/integration/limits.test.js fails if these values and the schema ever disagree.
 */
const ENQUIRY_LIMITS = Object.freeze({
  name: 100, // enquiries.full_name VARCHAR(100)
  subject: 150, // enquiries.subject VARCHAR(150)
  message: 2000, // enquiries.message TEXT (application limit only)
  email: 254, // enquiries.email VARCHAR(254) (AS2)
});

/** Length in Unicode code points (matches MySQL CHAR_LENGTH for utf8mb4). */
function codePointLength(value) {
  let n = 0;
  // eslint-disable-next-line no-unused-vars
  for (const _ of value) n += 1;
  return n;
}

module.exports = { ENQUIRY_LIMITS, codePointLength };
