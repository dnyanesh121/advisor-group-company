/**
 * Field rules for the public enquiry forms (Contactus.jsx on the five business pages and
 * ContactUs/Getintouch.jsx on /contact-us). They mirror the backend validator
 * (backend-mysql/src/modules/enquiries/submission.js), which enforces every rule again
 * independently; the messages are the same text, so a 400 from the server reads the same
 * as an error found in the browser.
 *
 *   name     required, trimmed, 2–100 characters, no control characters
 *   mobile   required, exactly 10 digits (no spaces, letters, symbols or +91),
 *            and not one digit repeated ten times
 *   email    required, browser type=email format, at most 254 characters
 *   subject  optional, at most 150 characters
 *   message  required, at most 2000 characters
 *   interest optional; when given, one of the form's business names (the server checks
 *            it against the active business records)
 *
 * Lengths are counted in Unicode code points, as the backend and MySQL do.
 */

export const LIMITS = Object.freeze({ nameMin: 2, name: 100, email: 254, subject: 150, message: 2000 });

export const FIELD_MESSAGES = Object.freeze({
  nameRequired: 'Name is required',
  nameTooShort: `Name must be at least ${LIMITS.nameMin} characters`,
  controlChars: 'Control characters are not allowed',
  mobileRequired: 'Mobile is required',
  mobileFormat: 'Mobile must be exactly 10 digits',
  mobileInvalid: 'Enter a valid mobile number',
  emailRequired: 'Email is required',
  emailInvalid: 'Enter a valid email address',
  messageRequired: 'Message is required',
  interestInvalid: 'Please choose an option from the list',
  tooLong: (max) => `Must be at most ${max} characters`,
});

/** Status line shown with inline field errors. */
export const FIX_FIELDS_MESSAGE = 'Please correct the highlighted fields.';

// eslint-disable-next-line no-control-regex -- intentional: control characters are what this rejects
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const TEN_DIGITS = /^[0-9]{10}$/;
const REPEATED_DIGIT = /^([0-9])\1{9}$/;
// The HTML "valid email address" rule: the same pattern zod uses on the server (z.regexes.html5Email).
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

const length = (value) => [...value].length;
const text = (value) => (typeof value === 'string' ? value : '');

/** The error message for one field, or '' when the value is valid. */
export function validateField(field, rawValue, { interests } = {}) {
  const raw = text(rawValue);
  const value = raw.trim();
  switch (field) {
    case 'name':
      if (!value) return FIELD_MESSAGES.nameRequired;
      if (CONTROL_CHARS.test(value)) return FIELD_MESSAGES.controlChars;
      if (length(value) < LIMITS.nameMin) return FIELD_MESSAGES.nameTooShort;
      if (length(value) > LIMITS.name) return FIELD_MESSAGES.tooLong(LIMITS.name);
      return '';
    case 'mobile':
      // Never trimmed or reformatted: what the visitor typed is what is sent.
      if (raw === '') return FIELD_MESSAGES.mobileRequired;
      if (!TEN_DIGITS.test(raw)) return FIELD_MESSAGES.mobileFormat;
      if (REPEATED_DIGIT.test(raw)) return FIELD_MESSAGES.mobileInvalid;
      return '';
    case 'email':
      if (!value) return FIELD_MESSAGES.emailRequired;
      if (length(value) > LIMITS.email) return FIELD_MESSAGES.tooLong(LIMITS.email);
      if (!EMAIL.test(value)) return FIELD_MESSAGES.emailInvalid;
      return '';
    case 'subject':
      return length(value) > LIMITS.subject ? FIELD_MESSAGES.tooLong(LIMITS.subject) : '';
    case 'message':
      if (!value) return FIELD_MESSAGES.messageRequired;
      if (length(value) > LIMITS.message) return FIELD_MESSAGES.tooLong(LIMITS.message);
      return '';
    case 'interest':
      return value && interests && !interests.includes(value) ? FIELD_MESSAGES.interestInvalid : '';
    default:
      return '';
  }
}

/** Errors for the given fields: { field: message } for invalid fields only. */
export function validateEnquiry(values, fields, options) {
  const errors = {};
  for (const field of fields) {
    const message = validateField(field, values[field], options);
    if (message) errors[field] = message;
  }
  return errors;
}

/** The payload sent to the API: name and email trimmed, email lower-cased, mobile untouched. */
export function normaliseEnquiry(values) {
  const out = { ...values };
  if (typeof out.name === 'string') out.name = out.name.trim();
  if (typeof out.email === 'string') out.email = out.email.trim().toLowerCase();
  return out;
}

/**
 * Splits server field errors into those the form can show under a field and a flag for
 * any it cannot (for example `interest` on a form without that field).
 */
export function serverFieldErrors(fieldErrors, fields) {
  const errors = {};
  let unshown = false;
  for (const { field, message } of fieldErrors || []) {
    if (fields.includes(field)) {
      if (!errors[field]) errors[field] = message;
    } else {
      unshown = true;
    }
  }
  return { errors, unshown };
}
