'use strict';

const { enquiryBody, MESSAGES } = require('../../src/modules/enquiries/submission');
const { ENQUIRY_LIMITS } = require('../../src/config/limits');

/** Public enquiry field rules (Phase 7). Validator only: no database, no HTTP. */
const VALID = { name: 'Asha Patil', mobile: '9876543210', email: 'asha@example.com', subject: 'Policy', message: 'Please call me' };
const parse = (over) => enquiryBody.safeParse({ ...VALID, ...over });
const without = (field) => {
  const body = { ...VALID };
  delete body[field];
  return enquiryBody.safeParse(body);
};
const issues = (result) => result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
const expectError = (result, field, message) => {
  expect(result.success).toBe(false);
  expect(issues(result)).toEqual([{ field, message }]);
};

describe('valid input', () => {
  test('a complete enquiry is accepted and normalised', () => {
    const r = parse({ name: '  Asha Patil ', email: ' Asha@Example.COM ', subject: '  ', message: ' hi ', interest: ' Loans ', extra: 'x' });
    expect(r.success).toBe(true);
    expect(r.data).toEqual({ name: 'Asha Patil', mobile: '9876543210', email: 'asha@example.com', interest: 'Loans', subject: null, message: 'hi' });
  });

  test('minimum: name of 2 characters, no subject, no interest', () => {
    const r = enquiryBody.safeParse({ name: 'Al', mobile: '0123456789', email: 'a@b', message: 'm' });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ interest: null, subject: null });
  });

  test('every limit is inclusive', () => {
    const r = parse({
      name: 'n'.repeat(ENQUIRY_LIMITS.name),
      email: `${'a'.repeat(ENQUIRY_LIMITS.email - 12)}@example.com`,
      subject: 's'.repeat(ENQUIRY_LIMITS.subject),
      message: 'm'.repeat(ENQUIRY_LIMITS.message),
    });
    expect(r.success).toBe(true);
  });
});

describe('name', () => {
  test.each([[''], ['   '], [null]])('%j → required', (name) => expectError(parse({ name }), 'name', MESSAGES.nameRequired));
  test('absent → required', () => expectError(without('name'), 'name', MESSAGES.nameRequired));
  test.each([['A'], [' B '], ['🙏']])('%j → too short', (name) => expectError(parse({ name }), 'name', MESSAGES.nameTooShort));
  test('over 100 characters (code points) → too long', () => {
    expectError(parse({ name: 'x'.repeat(101) }), 'name', 'Must be at most 100 characters');
    expect(parse({ name: '🙏'.repeat(100) }).success).toBe(true);
  });
  test('control characters → rejected', () => expectError(parse({ name: 'Ab\u0007' }), 'name', MESSAGES.controlChars));
  test('non-string → must be a string', () => expectError(parse({ name: 12 }), 'name', MESSAGES.notString));
});

describe('mobile', () => {
  test.each([[''], [null]])('%j → required', (mobile) => expectError(parse({ mobile }), 'mobile', MESSAGES.mobileRequired));
  test('absent → required', () => expectError(without('mobile'), 'mobile', MESSAGES.mobileRequired));
  test.each([['987654321'], ['98765432101'], ['98765 43210'], [' 9876543210'], ['+919876543210'], ['+91 9876543210'], ['98765-43210'], ['98765abcde'], ['９８７６５４３２１０']])(
    '%j → exactly 10 digits',
    (mobile) => expectError(parse({ mobile }), 'mobile', MESSAGES.mobileFormat),
  );
  test.each([['0000000000'], ['1111111111'], ['9999999999']])('%j → repeated digit rejected', (mobile) =>
    expectError(parse({ mobile }), 'mobile', MESSAGES.mobileInvalid),
  );
  test('numbers that only start or end with repeats are fine; no starting-digit rule (D4)', () => {
    for (const mobile of ['9000000000', '9999999998', '0123456789']) expect(parse({ mobile }).success).toBe(true);
  });
  test('non-string → must be a string', () => expectError(parse({ mobile: 9876543210 }), 'mobile', MESSAGES.notString));
});

describe('email', () => {
  test.each([[''], ['   '], [null]])('%j → required', (email) => expectError(parse({ email }), 'email', MESSAGES.emailRequired));
  test('absent → required', () => expectError(without('email'), 'email', MESSAGES.emailRequired));
  test.each([['plainaddress'], ['bad@'], ['@example.com'], ['a b@example.com'], ['a@b..c'], ['a@-b.com']])('%j → invalid', (email) =>
    expectError(parse({ email }), 'email', MESSAGES.emailInvalid),
  );
  test('over 254 characters → too long', () => {
    expectError(parse({ email: `${'a'.repeat(243)}@example.com` }), 'email', 'Must be at most 254 characters');
  });
  test('stored lower-case and trimmed', () => expect(parse({ email: ' X.Y@EXAMPLE.IN ' }).data.email).toBe('x.y@example.in'));
});

describe('subject (optional) and message (required)', () => {
  test.each([[''], ['  '], [null]])('subject %j → not supplied', (subject) => expect(parse({ subject }).data.subject).toBeNull());
  test('subject absent → not supplied', () => expect(without('subject').data.subject).toBeNull());
  test('subject over 150 → too long', () => expectError(parse({ subject: 's'.repeat(151) }), 'subject', 'Must be at most 150 characters'));
  test('subject non-string → must be a string', () => expectError(parse({ subject: 5 }), 'subject', MESSAGES.notString));
  test.each([[''], [' \n '], [null]])('message %j → required', (message) => expectError(parse({ message }), 'message', MESSAGES.messageRequired));
  test('message absent → required', () => expectError(without('message'), 'message', MESSAGES.messageRequired));
  test('message over 2000 → too long', () => expectError(parse({ message: 'm'.repeat(2001) }), 'message', 'Must be at most 2000 characters'));
});

test('an empty body lists every required field once, in form order', () => {
  expect(issues(enquiryBody.safeParse({}))).toEqual([
    { field: 'name', message: MESSAGES.nameRequired },
    { field: 'mobile', message: MESSAGES.mobileRequired },
    { field: 'email', message: MESSAGES.emailRequired },
    { field: 'message', message: MESSAGES.messageRequired },
  ]);
});
