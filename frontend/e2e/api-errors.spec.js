// E1–E7: how each answer of the API (all mocked) is shown. Errors keep every value in the
// form, show the site's own text (never the server's), and leave the form ready to resend.
// E8 (a build without VITE_API_URL) is in no-api-build.spec.js.
import { expect, test } from './support/fixtures.js';
import { installSimulatedTime, pauseTime, requestTimeouts } from './support/clock.js';
import {
  FIELD_MESSAGES,
  FIX_FIELDS_MESSAGE,
  FORM_A,
  FORM_B,
  FORMS,
  HELPLINE,
  MESSAGES,
  VISITOR,
  expectFieldError,
  expectNoFieldErrors,
  expectRequests,
  expectedBody,
  openForm,
} from './support/forms.js';
import { validationFailed } from './support/mockApi.js';

// Text a hostile or broken server might send; it must never reach the page.
const SERVER_TEXT = 'SERVER-SUPPLIED TEXT <b>internal</b> stack: Error at db.js:42';

/** Submits a valid enquiry against `answer` and returns the form, with the common checks done. */
async function submitAgainst(page, enquiryApi, spec, answer) {
  const api = await enquiryApi(answer);
  const f = await openForm(page, spec);
  await f.fillValid();
  const typed = await f.values();
  await f.submit();
  return { api, f, typed };
}

/** After an error: one request, every value kept, the button ready again. */
async function expectKeptAndReady({ api, f, typed }) {
  expectRequests(api, 1);
  expect(api.requests[0].body).toStrictEqual(expectedBody(f.spec, {}, f.spec === FORM_A ? 'Insurance' : ''));
  expect(await f.values(), 'values kept').toStrictEqual(typed);
  await expect(f.button).toBeEnabled();
  await expect(f.button).toHaveText(f.spec.button);
  await expect(f.status).not.toContainText(SERVER_TEXT);
}

for (const spec of FORMS) {
  test.describe(`${spec.id}`, () => {
    test.describe('E1 400 with field errors', () => {
      test('an error for a field of the form is shown under it, with focus', async ({ page, enquiryApi }) => {
        const run = await submitAgainst(page, enquiryApi, spec, {
          status: 400,
          body: validationFailed([{ field: 'email', message: FIELD_MESSAGES.emailInvalid }]),
        });
        await expectFieldError(run.f, 'email', FIELD_MESSAGES.emailInvalid);
        await expect(run.f.form.locator('[aria-invalid="true"]')).toHaveCount(1);
        await expect(run.f.field('email')).toBeFocused();
        await expect(run.f.status).toHaveText(FIX_FIELDS_MESSAGE);
        await expectKeptAndReady(run);
      });

      test('several errors: each under its field, focus on the first in form order', async ({ page, enquiryApi }) => {
        const run = await submitAgainst(page, enquiryApi, spec, {
          status: 400,
          body: validationFailed([
            { field: 'message', message: FIELD_MESSAGES.messageRequired },
            { field: 'mobile', message: FIELD_MESSAGES.mobileInvalid },
          ]),
        });
        await expectFieldError(run.f, 'mobile', FIELD_MESSAGES.mobileInvalid);
        await expectFieldError(run.f, 'message', FIELD_MESSAGES.messageRequired);
        await expect(run.f.field('mobile')).toBeFocused();
        await expect(run.f.status).toHaveText(FIX_FIELDS_MESSAGE);
        await expectKeptAndReady(run);
      });

      // Form A has no Subject; Form B has no Interested in.
      const missing = spec === FORM_A
        ? { field: 'subject', label: 'Subject', message: 'Must be at most 150 characters' }
        : { field: 'interest', label: 'Interested in', message: FIELD_MESSAGES.interestInvalid };

      test(`an error for a field the form does not have (${missing.field}) is named in the status line`, async ({ page, enquiryApi }) => {
        const run = await submitAgainst(page, enquiryApi, spec, {
          status: 400,
          body: validationFailed([{ field: missing.field, message: missing.message }]),
        });
        await expect(run.f.status).toHaveText(`${MESSAGES.validation} ${missing.label}: ${missing.message}.`);
        await expectNoFieldErrors(run.f);
        await expectKeptAndReady(run);
      });

      test('shown and unshown errors together: inline error plus the full list in the status line', async ({ page, enquiryApi }) => {
        const run = await submitAgainst(page, enquiryApi, spec, {
          status: 400,
          body: validationFailed([
            { field: 'email', message: FIELD_MESSAGES.emailInvalid },
            { field: missing.field, message: missing.message },
          ]),
        });
        await expectFieldError(run.f, 'email', FIELD_MESSAGES.emailInvalid);
        await expect(run.f.field('email')).toBeFocused();
        await expect(run.f.status).toHaveText(
          `${MESSAGES.validation} Email: ${FIELD_MESSAGES.emailInvalid}. ${missing.label}: ${missing.message}.`,
        );
        await expectKeptAndReady(run);
      });
    });

    test.describe('E2 400 errors the form cannot use are ignored', () => {
      const bodies = [
        ['an unknown field', validationFailed([{ field: 'password', message: SERVER_TEXT }])],
        ['the API\'s "(body)" error', validationFailed([{ field: '(body)', message: 'Unknown field' }])],
        ['a message longer than 200 characters', validationFailed([{ field: 'email', message: `${SERVER_TEXT} ${'x'.repeat(200)}` }])],
        ['a message that is not text', validationFailed([{ field: 'email', message: { html: SERVER_TEXT } }])],
        ['no errors list', { success: false, message: SERVER_TEXT }],
        ['a body that is not JSON', SERVER_TEXT],
      ];
      for (const [label, body] of bodies) {
        test(`${label}: the generic validation message only`, async ({ page, enquiryApi }) => {
          const run = await submitAgainst(page, enquiryApi, spec, { status: 400, body });
          await expect(run.f.status).toHaveText(MESSAGES.validation);
          await expectNoFieldErrors(run.f);
          await expectKeptAndReady(run);
        });
      }
    });

    test.describe('E3–E4 other HTTP errors show the site\'s own message', () => {
      const cases = [
        [429, 'rateLimit'],
        [403, 'forbidden'],
        [413, 'tooLarge'],
        [415, 'server'],
        [500, 'server'],
        [502, 'server'],
        [503, 'unavailable'],
      ];
      for (const [status, key] of cases) {
        test(`${status}: ${key} message${key === 'tooLarge' ? '' : ` with the helpline`}`, async ({ page, enquiryApi }) => {
          const run = await submitAgainst(page, enquiryApi, spec, {
            status,
            body: { success: false, message: SERVER_TEXT, code: 'E2E', requestId: 'e2e-request' },
          });
          await expect(run.f.status).toHaveText(MESSAGES[key]);
          if (key !== 'tooLarge') await expect(run.f.status).toContainText(HELPLINE);
          await expectNoFieldErrors(run.f);
          await expectKeptAndReady(run);
        });
      }
    });

    test.describe('E5 network failure', () => {
      for (const abort of ['failed', 'connectionrefused', 'internetdisconnected']) {
        test(`${abort}: network message`, async ({ page, enquiryApi }) => {
          const run = await submitAgainst(page, enquiryApi, spec, { abort });
          await expect(run.f.status).toHaveText(MESSAGES.network);
          await expectNoFieldErrors(run.f);
          await expectKeptAndReady(run);
        });
      }
    });

    test('E6 no answer within 60 s (simulated): timeout message', async ({ page, enquiryApi }) => {
      await installSimulatedTime(page);
      const api = await enquiryApi({ gate: new Promise(() => {}) }); // never answers
      const f = await openForm(page, spec);
      await pauseTime(page);
      await f.fillValid();
      const typed = await f.values();
      await f.submit();

      await expect.poll(() => api.requests.length).toBe(1);
      expect(await requestTimeouts(page)).toStrictEqual([60_000]);
      await page.clock.runFor(59_999);
      await expect(f.status).toHaveText(MESSAGES.slow);
      await expect(f.button).toBeDisabled();
      await page.clock.runFor(1);
      await expect(f.status).toHaveText(MESSAGES.timeout);
      await expect(f.status).toContainText(HELPLINE);
      await expectKeptAndReady({ api, f, typed });
    });

    test.describe('E7 any 2xx answer counts as received', () => {
      const answers = [
        ['201 with an empty body', { status: 201, body: '', contentType: 'text/plain' }],
        ['201 with a body that is not JSON', { status: 201, body: 'Created', contentType: 'text/plain' }],
        ['200 with an empty JSON object', { status: 200, body: {} }],
        ['204 with no body', { status: 204, body: '' }],
      ];
      for (const [label, answer] of answers) {
        test(label, async ({ page, enquiryApi }) => {
          const run = await submitAgainst(page, enquiryApi, spec, answer);
          await expect(run.f.status).toHaveText(spec.success(VISITOR.name));
          expectRequests(run.api, 1);
          await expect(run.f.field('name')).toHaveValue('');
        });
      }
    });
  });
}

test('E1 the forms do not show a server message under the wrong field (Form B field ids are per form)', async ({ page, enquiryApi }) => {
  const run = await submitAgainst(page, enquiryApi, FORM_B, {
    status: 400,
    body: validationFailed([{ field: 'name', message: FIELD_MESSAGES.nameTooShort }]),
  });
  await expectFieldError(run.f, 'name', FIELD_MESSAGES.nameTooShort);
  for (const other of ['email', 'mobile', 'subject', 'message']) await expect(run.f.field(other)).not.toHaveAttribute('aria-invalid');
});
