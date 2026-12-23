// V1–V7: the field rules of src/lib/enquiryValidation.js as the visitor meets them in the
// browser. An invalid enquiry is never sent; the first invalid field gets the focus; every
// value the visitor typed stays in the form.
import { expect, test } from './support/fixtures.js';
import {
  BUSINESS_PAGES,
  FIELD_MESSAGES,
  FIX_FIELDS_MESSAGE,
  FORM_A,
  FORM_B,
  FORMS,
  LIMITS,
  VISITOR,
  expectFieldError,
  expectNoFieldErrors,
  expectRequests,
  expectedBody,
  openForm,
} from './support/forms.js';

/** Fills a valid enquiry with one field changed, submits, and checks it is refused. */
async function expectRefused(page, api, spec, name, value, message) {
  const f = await openForm(page, spec);
  await f.fillValid({ [name]: value });
  const typed = await f.values();
  await f.submit();

  await expectFieldError(f, name, message);
  await expect(f.form.locator('[aria-invalid="true"]')).toHaveCount(1);
  await expect(f.field(name)).toBeFocused();
  await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE);
  expect(await f.values(), 'values kept').toStrictEqual(typed);
  await expect(f.button).toBeEnabled();
  expectRequests(api, 0);
}

/** Fills a valid enquiry with `values`, checks the inputs hold `shown`, submits, checks the body. */
async function expectAccepted(page, api, spec, values, { shown = values, sent = shown } = {}) {
  const f = await openForm(page, spec);
  await f.fillValid(values);
  for (const [name, value] of Object.entries(shown)) await expect(f.field(name)).toHaveValue(value);
  await f.submit();
  await expect(f.status).toHaveText(spec.success(sent.name ?? VISITOR.name));
  expectRequests(api, 1);
  expect(api.requests[0].body).toStrictEqual(expectedBody(spec, sent, spec === FORM_A ? 'Insurance' : ''));
}

const REQUIRED_MESSAGES = {
  name: FIELD_MESSAGES.nameRequired,
  mobile: FIELD_MESSAGES.mobileRequired,
  email: FIELD_MESSAGES.emailRequired,
  message: FIELD_MESSAGES.messageRequired,
};

test.describe('V1 an empty form is not sent', () => {
  const cases = [...BUSINESS_PAGES.map((p) => [FORM_A, p.path]), [FORM_B, FORM_B.path]];
  for (const [spec, path] of cases) {
    test(`${spec.id} on ${path}: every required field is marked, focus on the first`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi();
      const f = await openForm(page, spec, path);
      await f.submit();

      for (const name of spec.required) await expectFieldError(f, name, REQUIRED_MESSAGES[name]);
      await expect(f.form.locator('[aria-invalid="true"]')).toHaveCount(spec.required.length);
      for (const name of spec.order.filter((n) => !spec.required.includes(n))) {
        await expect(f.field(name)).not.toHaveAttribute('aria-invalid');
      }
      await expect(f.field(spec.order[0])).toBeFocused();
      await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE);
      await expect(f.button).toBeEnabled();
      expectRequests(api, 0);
    });
  }
});

test.describe('V2 name', () => {
  for (const spec of FORMS) {
    test.describe(spec.id, () => {
      test('spaces only: required', ({ page, enquiryApi }) =>
        enquiryApi().then((api) => expectRefused(page, api, spec, 'name', '     ', FIELD_MESSAGES.nameRequired)));
      test('one character: too short', ({ page, enquiryApi }) =>
        enquiryApi().then((api) => expectRefused(page, api, spec, 'name', 'A', FIELD_MESSAGES.nameTooShort)));
      test('a control character: refused', ({ page, enquiryApi }) =>
        enquiryApi().then((api) => expectRefused(page, api, spec, 'name', 'Ab\u0007cd', FIELD_MESSAGES.controlChars)));
      test('two characters: accepted', ({ page, enquiryApi }) =>
        enquiryApi().then((api) => expectAccepted(page, api, spec, { name: 'Al' })));
      test(`more than ${LIMITS.name} characters cannot be typed; ${LIMITS.name} are accepted`, ({ page, enquiryApi }) =>
        enquiryApi().then((api) =>
          expectAccepted(page, api, spec, { name: 'N'.repeat(LIMITS.name + 1) }, { shown: { name: 'N'.repeat(LIMITS.name) } }),
        ));
    });
  }
});

test.describe('V3 mobile', () => {
  const refused = [
    ['nine digits', '900000000', FIELD_MESSAGES.mobileFormat],
    ['letters', 'abcdefghij', FIELD_MESSAGES.mobileFormat],
    ['a +91 prefix', '+919000000001', FIELD_MESSAGES.mobileFormat],
    ['a space inside', '90000 0000', FIELD_MESSAGES.mobileFormat],
    ['a leading space (never trimmed)', ' 900000001', FIELD_MESSAGES.mobileFormat],
    ['ten zeros', '0000000000', FIELD_MESSAGES.mobileInvalid],
    ['one digit repeated', '9999999999', FIELD_MESSAGES.mobileInvalid],
  ];
  for (const spec of FORMS) {
    test.describe(spec.id, () => {
      for (const [label, value, message] of refused) {
        test(`${label}: refused`, ({ page, enquiryApi }) =>
          enquiryApi().then((api) => expectRefused(page, api, spec, 'mobile', value, message)));
      }
      test('the field stops at 10 characters; 10 digits are sent unchanged', ({ page, enquiryApi }) =>
        enquiryApi().then((api) =>
          expectAccepted(page, api, spec, { mobile: '98765432101' }, { shown: { mobile: '9876543210' } }),
        ));
      test('numeric keyboard and telephone autocomplete', async ({ page }) => {
        const f = await openForm(page, spec);
        const mobile = f.field('mobile');
        await expect(mobile).toHaveAttribute('type', 'tel');
        await expect(mobile).toHaveAttribute('inputmode', 'numeric');
        await expect(mobile).toHaveAttribute('maxlength', '10');
        await expect(mobile).toHaveAttribute('autocomplete', 'tel-national');
      });
    });
  }
});

test.describe('V4 email', () => {
  const refused = [
    ['no domain', 'a@', FIELD_MESSAGES.emailInvalid],
    ['no @', 'e2e.visitor.example.test', FIELD_MESSAGES.emailInvalid],
    ['a space inside', 'a b@example.test', FIELD_MESSAGES.emailInvalid],
    ['no local part', '@example.test', FIELD_MESSAGES.emailInvalid],
    ['a domain label starting with -', 'a@-example.test', FIELD_MESSAGES.emailInvalid],
  ];
  // 254 characters in all: the longest address the form and the API accept.
  const longest = `${'a'.repeat(LIMITS.email - '@example.test'.length)}@example.test`;
  for (const spec of FORMS) {
    test.describe(spec.id, () => {
      for (const [label, value, message] of refused) {
        test(`${label}: refused`, ({ page, enquiryApi }) =>
          enquiryApi().then((api) => expectRefused(page, api, spec, 'email', value, message)));
      }
      test('a single-label domain (a@b) is a valid HTML address: accepted, as by the API', ({ page, enquiryApi }) =>
        enquiryApi().then((api) => expectAccepted(page, api, spec, { email: 'a@b' })));
      test('upper case is accepted and sent in lower case', ({ page, enquiryApi }) =>
        enquiryApi().then((api) =>
          expectAccepted(page, api, spec, { email: 'E2E.Visitor@Example.TEST' }, { sent: { email: VISITOR.email } }),
        ));
      test(`more than ${LIMITS.email} characters cannot be typed; ${LIMITS.email} are accepted`, ({ page, enquiryApi }) =>
        enquiryApi().then((api) =>
          expectAccepted(page, api, spec, { email: `a${longest}` }, { shown: { email: `a${longest}`.slice(0, LIMITS.email) }, sent: { email: `a${longest}`.slice(0, LIMITS.email) } }),
        ));
      test('email keyboard and autocomplete', async ({ page }) => {
        const f = await openForm(page, spec);
        await expect(f.field('email')).toHaveAttribute('type', 'email');
        await expect(f.field('email')).toHaveAttribute('inputmode', 'email');
        await expect(f.field('email')).toHaveAttribute('autocomplete', 'email');
      });
    });
  }
});

test.describe('V5 message and subject', () => {
  for (const spec of FORMS) {
    test.describe(spec.id, () => {
      test('message of spaces only: required', ({ page, enquiryApi }) =>
        enquiryApi().then((api) => expectRefused(page, api, spec, 'message', '   \n  ', FIELD_MESSAGES.messageRequired)));
      test(`message: more than ${LIMITS.message} characters cannot be typed; ${LIMITS.message} are accepted`, ({ page, enquiryApi }) =>
        enquiryApi().then((api) =>
          expectAccepted(page, api, spec, { message: 'm'.repeat(LIMITS.message + 1) }, { shown: { message: 'm'.repeat(LIMITS.message) } }),
        ));
    });
  }
  test(`Form B subject: more than ${LIMITS.subject} characters cannot be typed; ${LIMITS.subject} are accepted`, ({ page, enquiryApi }) =>
    enquiryApi().then((api) =>
      expectAccepted(page, api, FORM_B, { subject: 's'.repeat(LIMITS.subject + 1) }, { shown: { subject: 's'.repeat(LIMITS.subject) } }),
    ));
});

test.describe('V6 errors update as the visitor corrects the form', () => {
  for (const spec of FORMS) {
    test(`${spec.id}: each message goes once its field is fixed, then the status line clears`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi();
      const f = await openForm(page, spec);
      await f.submit();
      await expect(f.form.locator('[aria-invalid="true"]')).toHaveCount(4);

      // A field already marked is re-checked while typing: the message follows the value.
      await f.field('mobile').fill('123');
      await expectFieldError(f, 'mobile', FIELD_MESSAGES.mobileFormat);
      await f.field('mobile').fill(VISITOR.mobile);
      await expect(f.field('mobile')).not.toHaveAttribute('aria-invalid');
      await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE); // others still invalid

      await f.field('name').fill(VISITOR.name);
      await f.field('email').fill(VISITOR.email);
      await expect(f.form.locator('[aria-invalid="true"]')).toHaveCount(1);
      await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE);

      await f.field('message').fill(VISITOR.message);
      await expectNoFieldErrors(f);
      await expect(f.status).toHaveText('');
      expectRequests(api, 0);

      await f.submit();
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      expectRequests(api, 1);
    });
  }
});

test.describe('V7 lengths count characters, not UTF-16 code units; any script is sent unchanged', () => {
  for (const spec of FORMS) {
    test.describe(spec.id, () => {
      test('one emoji is one character: too short for a name', ({ page, enquiryApi }) =>
        enquiryApi().then((api) => expectRefused(page, api, spec, 'name', '😀', FIELD_MESSAGES.nameTooShort)));
      test('two emoji make a valid name; Indic text is sent exactly as typed', ({ page, enquiryApi }) =>
        enquiryApi().then((api) =>
          expectAccepted(page, api, spec, { name: '😀😀', message: 'नमस्ते, मुझे बीमा के बारे में जानकारी चाहिए। வணக்கம் 🙏' }),
        ));
      test('a Devanagari name is accepted', ({ page, enquiryApi }) =>
        enquiryApi().then((api) => expectAccepted(page, api, spec, { name: 'राम कुमार' })));
    });
  }
});
