// S1–S4: successful submissions against the mocked API.
import { expect, test } from './support/fixtures.js';
import {
  BUSINESS_PAGES,
  FORM_A,
  FORM_B,
  VISITOR,
  expectNoFieldErrors,
  expectRequests,
  expectedBody,
  openForm,
} from './support/forms.js';

test.describe('S1 a valid enquiry is sent once, confirmed and the form is reset', () => {
  for (const { path, interest } of BUSINESS_PAGES) {
    test(`Form A on ${path}`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi();
      const f = await openForm(page, FORM_A, path);
      await f.fillValid();
      await f.submit();

      await expect(f.status).toHaveText(FORM_A.success());
      expectRequests(api, 1);
      expect(api.requests[0].body).toStrictEqual(expectedBody(FORM_A, {}, interest));
      expect(await f.values()).toStrictEqual({ name: '', mobile: '', email: '', interest, message: '' });
      await expectNoFieldErrors(f);
      await expect(f.button).toBeEnabled();
      await expect(f.button).toHaveText(FORM_A.button);
    });
  }

  test('Form B on /contact-us', async ({ page, enquiryApi }) => {
    const api = await enquiryApi();
    const f = await openForm(page, FORM_B);
    await f.fillValid();
    await f.submit();

    await expect(f.status).toHaveText(FORM_B.success(VISITOR.name));
    expectRequests(api, 1);
    expect(api.requests[0].body).toStrictEqual(expectedBody(FORM_B));
    expect(await f.values()).toStrictEqual({ name: '', email: '', mobile: '', subject: '', message: '' });
    await expectNoFieldErrors(f);
    await expect(f.button).toBeEnabled();
    await expect(f.button).toHaveText(FORM_B.button);
  });
});

test.describe('S2 the request body is exactly what the API expects', () => {
  const typed = {
    name: '   E2E Test Visitor   ',
    email: '  E2E.Visitor+Tag@Example.TEST  ',
    mobile: '9000000001',
    message: '  Line one\nLine two  ',
  };
  const sent = {
    name: 'E2E Test Visitor', // trimmed
    email: 'e2e.visitor+tag@example.test', // trimmed and lower-cased
    mobile: '9000000001', // never reformatted
    message: '  Line one\nLine two  ', // sent as typed (the server trims it)
  };

  test('Form A: name and email normalised, mobile and message as typed, no extra fields', async ({ page, enquiryApi }) => {
    const api = await enquiryApi();
    const f = await openForm(page, FORM_A);
    await f.fill(typed);
    await f.submit();
    await expect(f.status).toHaveText(FORM_A.success());
    expectRequests(api, 1);
    expect(api.requests[0].body).toStrictEqual({ ...sent, interest: 'Insurance' });
  });

  test('Form B: name and email normalised, mobile and message as typed, no extra fields', async ({ page, enquiryApi }) => {
    const api = await enquiryApi();
    const f = await openForm(page, FORM_B);
    await f.fill(typed);
    await f.submit();
    await expect(f.status).toHaveText(FORM_B.success(sent.name));
    expectRequests(api, 1);
    expect(api.requests[0].body).toStrictEqual({ ...sent, subject: '' });
  });
});

test.describe('S3 Form A sends the business the visitor chose', () => {
  for (const [i, { path, interest }] of BUSINESS_PAGES.entries()) {
    const other = BUSINESS_PAGES[(i + 1) % BUSINESS_PAGES.length].interest;
    test(`${path}: preselects "${interest}"; a changed choice is sent instead`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi();
      const f = await openForm(page, FORM_A, path);
      await expect(f.field('interest')).toHaveValue(interest);
      await expect(f.field('interest').locator('option')).toHaveText(['', 'Insurance', 'Mutual Funds', 'Loans', 'Real Estate', 'Web and Digital']);

      await f.fillValid({ interest: other });
      await f.submit();
      await expect(f.status).toHaveText(FORM_A.success());
      expectRequests(api, 1);
      expect(api.requests[0].body).toStrictEqual(expectedBody(FORM_A, { interest: other }));
      // After the reset the page's own business is selected again.
      await expect(f.field('interest')).toHaveValue(interest);
    });
  }

  test('the empty choice is allowed and sent as an empty interest', async ({ page, enquiryApi }) => {
    const api = await enquiryApi();
    const f = await openForm(page, FORM_A, '/loans');
    await f.fillValid({ interest: '' });
    await f.submit();
    await expect(f.status).toHaveText(FORM_A.success());
    expectRequests(api, 1);
    expect(api.requests[0].body).toStrictEqual(expectedBody(FORM_A, { interest: '' }));
  });
});

test.describe('S4 Form B: Subject is optional', () => {
  test('left empty it is sent as ""', async ({ page, enquiryApi }) => {
    const api = await enquiryApi();
    const f = await openForm(page, FORM_B);
    await expect(f.field('subject')).not.toHaveAttribute('required');
    await f.fillValid();
    await f.submit();
    await expect(f.status).toHaveText(FORM_B.success(VISITOR.name));
    expectRequests(api, 1);
    expect(api.requests[0].body.subject).toBe('');
  });

  test('filled in it is sent as typed', async ({ page, enquiryApi }) => {
    const api = await enquiryApi();
    const f = await openForm(page, FORM_B);
    await f.fillValid({ subject: '  Policy renewal question  ' });
    await f.submit();
    await expect(f.status).toHaveText(FORM_B.success(VISITOR.name));
    expectRequests(api, 1);
    expect(api.requests[0].body).toStrictEqual(expectedBody(FORM_B, { subject: '  Policy renewal question  ' }));
  });
});
