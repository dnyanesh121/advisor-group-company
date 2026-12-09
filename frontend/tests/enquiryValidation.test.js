// Field rules shared by the enquiry forms. Run with `npm test` (Node's built-in test runner; no extra dependencies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELD_MESSAGES as M,
  LIMITS,
  normaliseEnquiry,
  serverFieldErrors,
  validateEnquiry,
  validateField,
} from '../src/lib/enquiryValidation.js';

const VALID = { name: 'Asha Patil', mobile: '9876543210', email: 'asha@example.com', interest: 'Loans', subject: 'Policy', message: 'Please call me' };
const CONTACTUS_FIELDS = ['name', 'mobile', 'email', 'interest', 'message'];
const GETINTOUCH_FIELDS = ['name', 'email', 'mobile', 'subject', 'message'];
const INTERESTS = ['Insurance', 'Mutual Funds', 'Loans', 'Real Estate', 'Web and Digital'];

test('valid enquiries from both forms have no errors', () => {
  assert.deepEqual(validateEnquiry(VALID, CONTACTUS_FIELDS, { interests: INTERESTS }), {});
  assert.deepEqual(validateEnquiry({ ...VALID, interest: '' }, CONTACTUS_FIELDS, { interests: INTERESTS }), {});
  assert.deepEqual(validateEnquiry({ ...VALID, subject: '' }, GETINTOUCH_FIELDS), {});
});

test('empty forms: every required field has its own message', () => {
  const empty = { name: '', mobile: '', email: '', interest: '', subject: '', message: '' };
  const expected = { name: M.nameRequired, mobile: M.mobileRequired, email: M.emailRequired, message: M.messageRequired };
  assert.deepEqual(validateEnquiry(empty, CONTACTUS_FIELDS, { interests: INTERESTS }), expected);
  assert.deepEqual(validateEnquiry(empty, GETINTOUCH_FIELDS), expected);
});

test('name: required, trimmed, 2–100 characters, no control characters', () => {
  for (const v of ['', '   ', undefined, null]) assert.equal(validateField('name', v), M.nameRequired);
  for (const v of ['A', ' B ', '🙏']) assert.equal(validateField('name', v), M.nameTooShort);
  assert.equal(validateField('name', 'Al'), '');
  assert.equal(validateField('name', ` ${'n'.repeat(LIMITS.name)} `), '');
  assert.equal(validateField('name', 'n'.repeat(101)), M.tooLong(100));
  assert.equal(validateField('name', '🙏'.repeat(100)), '', 'counted in code points, like the server');
  assert.equal(validateField('name', 'Ab\u0007'), M.controlChars);
});

test('mobile: exactly 10 digits, no reformatting, no repeated digit', () => {
  assert.equal(validateField('mobile', ''), M.mobileRequired);
  for (const v of ['987654321', '98765432101', ' 9876543210', '98765 43210', '+919876543210', '+91 98765', '98765-43210', '98765abcde', '９８７６５４３２１０']) {
    assert.equal(validateField('mobile', v), M.mobileFormat, v);
  }
  for (const d of '0123456789') assert.equal(validateField('mobile', d.repeat(10)), M.mobileInvalid);
  for (const v of ['9876543210', '0123456789', '9000000000', '9999999998']) assert.equal(validateField('mobile', v), '', v);
});

test('email: required, browser type=email format, at most 254', () => {
  for (const v of ['', '  ']) assert.equal(validateField('email', v), M.emailRequired);
  for (const v of ['plainaddress', 'bad@', '@example.com', 'a b@example.com', 'a@b..c', 'a@-b.com']) {
    assert.equal(validateField('email', v), M.emailInvalid, v);
  }
  for (const v of ['a@b', 'user@localhost', ' First.Last+tag@Sub.Example.co.in ']) assert.equal(validateField('email', v), '', v);
  assert.equal(validateField('email', `${'a'.repeat(243)}@example.com`), M.tooLong(254));
  assert.equal(validateField('email', `${'a'.repeat(242)}@example.com`), '');
});

test('subject optional (≤150), message required (≤2000)', () => {
  assert.equal(validateField('subject', ''), '');
  assert.equal(validateField('subject', 's'.repeat(150)), '');
  assert.equal(validateField('subject', 's'.repeat(151)), M.tooLong(150));
  for (const v of ['', ' \n ']) assert.equal(validateField('message', v), M.messageRequired);
  assert.equal(validateField('message', 'm'.repeat(2000)), '');
  assert.equal(validateField('message', 'm'.repeat(2001)), M.tooLong(2000));
});

test('interest: empty or one of the form options (exact, case-sensitive)', () => {
  for (const v of ['', ...INTERESTS]) assert.equal(validateField('interest', v, { interests: INTERESTS }), '', v);
  for (const v of ['insurance', 'Gold']) assert.equal(validateField('interest', v, { interests: INTERESTS }), M.interestInvalid, v);
});

test('messages match the server text exactly', () => {
  assert.deepEqual(
    [M.nameRequired, M.nameTooShort, M.controlChars, M.mobileRequired, M.mobileFormat, M.mobileInvalid, M.emailRequired, M.emailInvalid, M.messageRequired, M.tooLong(150)],
    ['Name is required', 'Name must be at least 2 characters', 'Control characters are not allowed', 'Mobile is required', 'Mobile must be exactly 10 digits',
      'Enter a valid mobile number', 'Email is required', 'Enter a valid email address', 'Message is required', 'Must be at most 150 characters'],
  );
});

test('normaliseEnquiry trims name and email, lower-cases email, leaves mobile and others untouched', () => {
  const out = normaliseEnquiry({ ...VALID, name: '  Asha ', email: ' Asha@Example.COM ', mobile: '9876543210', message: ' hi ' });
  assert.deepEqual(out, { ...VALID, name: 'Asha', email: 'asha@example.com', message: ' hi ' });
});

test('serverFieldErrors keeps the first error per form field and flags others', () => {
  const r = serverFieldErrors(
    [{ field: 'email', message: 'Email is required' }, { field: 'email', message: 'second' }, { field: 'interest', message: 'Unknown interest' }],
    GETINTOUCH_FIELDS,
  );
  assert.deepEqual(r, { errors: { email: 'Email is required' }, unshown: true });
  assert.deepEqual(serverFieldErrors(undefined, GETINTOUCH_FIELDS), { errors: {}, unshown: false });
});
