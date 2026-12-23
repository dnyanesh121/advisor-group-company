// Smoke tests: one successful enquiry through each public enquiry form, against the mocked
// API (nothing is sent anywhere). Test data is invented; example.test is a reserved domain.
import { expect, test } from './support/fixtures.js';
import { expectProductionHeaders } from './support/headers.js';
import { ENQUIRY_URL } from './support/mockApi.js';

const VISITOR = Object.freeze({
  name: 'E2E Test Visitor',
  mobile: '9000000001',
  email: 'E2E.Visitor@Example.TEST',
  message: 'Automated browser test enquiry. Mocked API, never sent.',
});

function expectOneEnquiry(api, body) {
  expect(api.requests).toHaveLength(1);
  const [request] = api.requests;
  expect(request.method).toBe('POST');
  expect(request.url).toBe(ENQUIRY_URL);
  expect(request.headers['content-type']).toMatch(/^application\/json\b/);
  expect(request.body).toStrictEqual(body);
}

test('Form A (business page /insurance): a valid enquiry is sent once and confirmed', async ({ page, enquiryApi }) => {
  const api = await enquiryApi();
  expectProductionHeaders(await page.goto('/insurance'), '/insurance');

  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Submit Enquiry' }) });
  await expect(form).toHaveCount(1);
  const fields = {
    name: form.getByLabel('Full Name'),
    mobile: form.getByLabel('Mobile Number'),
    email: form.getByLabel('Email Address'),
    interest: form.getByLabel('Interested in'),
    message: form.getByLabel('Message'),
  };
  await expect(fields.interest).toHaveValue('Insurance'); // preselected by the page

  await fields.name.fill(VISITOR.name);
  await fields.mobile.fill(VISITOR.mobile);
  await fields.email.fill(VISITOR.email);
  await fields.message.fill(VISITOR.message);
  await form.getByRole('button', { name: 'Submit Enquiry' }).click();

  await expect(form.getByRole('status')).toHaveText('Thank you, we’ve received your enquiry. Our team will contact you shortly.');
  expectOneEnquiry(api, {
    name: VISITOR.name,
    mobile: VISITOR.mobile,
    email: 'e2e.visitor@example.test', // trimmed and lower-cased by the form
    interest: 'Insurance',
    message: VISITOR.message,
  });

  // The form is reset for a new enquiry; the page's business stays selected.
  for (const name of ['name', 'mobile', 'email', 'message']) await expect(fields[name]).toHaveValue('');
  await expect(fields.interest).toHaveValue('Insurance');
  await expect(form.locator('[aria-invalid="true"]')).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Submit Enquiry' })).toBeEnabled();
  expect(api.requests).toHaveLength(1);
});

test('Form B (/contact-us): a valid enquiry is sent once and confirmed', async ({ page, enquiryApi }) => {
  const api = await enquiryApi();
  expectProductionHeaders(await page.goto('/contact-us'), '/contact-us');

  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Send Message' }) });
  await expect(form).toHaveCount(1);
  const fields = {
    name: form.getByLabel('Your Name'),
    email: form.getByLabel('Your Email'),
    mobile: form.getByLabel('Mobile Number'),
    subject: form.getByLabel('Subject'),
    message: form.getByLabel('Message'),
  };

  await fields.name.fill(VISITOR.name);
  await fields.email.fill(VISITOR.email);
  await fields.mobile.fill(VISITOR.mobile);
  await fields.message.fill(VISITOR.message); // Subject is optional and left empty
  await form.getByRole('button', { name: 'Send Message' }).click();

  await expect(form.getByRole('status')).toHaveText(
    `Thank you, ${VISITOR.name}! We’ve received your enquiry. Our team will contact you shortly.`,
  );
  expectOneEnquiry(api, {
    name: VISITOR.name,
    email: 'e2e.visitor@example.test',
    mobile: VISITOR.mobile,
    subject: '',
    message: VISITOR.message,
  });

  for (const field of Object.values(fields)) await expect(field).toHaveValue('');
  await expect(form.locator('[aria-invalid="true"]')).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Send Message' })).toBeEnabled();
  expect(api.requests).toHaveLength(1);
});
