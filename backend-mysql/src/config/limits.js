'use strict';

/**
 * Enquiry field limits: the ONE place the application reads them from.
 *
 * name / subject / message are PROVISIONAL (AS1 is CONDITIONAL). They were approved as an
 * interim decision only and must be confirmed by the read-only measurement of the real
 * legacy MongoDB data (E13). Production cutover stays blocked until AS1 is final.
 * Do not change the database column sizes here; a schema change needs its own approved
 * migration after E13.
 *
 * Lengths are counted in Unicode code points, the same unit MySQL uses for CHAR_LENGTH and
 * VARCHAR(n) in utf8mb4, so an accepted value always fits its column.
 * tests/integration/limits.test.js fails if these values and the schema ever disagree.
 */
const ENQUIRY_LIMITS = Object.freeze({
  provisional: true, // AS1 CONDITIONAL, pending E13
  name: 100, // enquiries.full_name VARCHAR(100)
  subject: 150, // enquiries.subject VARCHAR(150)
  message: 2000, // enquiries.message TEXT (application limit only)
  email: 254, // enquiries.email VARCHAR(254), approved (AS2), not provisional
});

/** Length in Unicode code points (matches MySQL CHAR_LENGTH for utf8mb4). */
function codePointLength(value) {
  let n = 0;
  // eslint-disable-next-line no-unused-vars
  for (const _ of value) n += 1;
  return n;
}

module.exports = { ENQUIRY_LIMITS, codePointLength };
