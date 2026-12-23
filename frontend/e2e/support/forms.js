// Page objects for the two public enquiry forms and the visible text they show.
//   Form A: src/components/Contactus.jsx on the five business pages
//   Form B: src/components/ContactUs/Getintouch.jsx on /contact-us
// Messages are taken from the modules the forms themselves use, so a test checks that the
// right message is shown in the right place, not a copy of its wording.
import { expect } from '@playwright/test';
import { MESSAGES } from '../../src/lib/enquiryApi.js';
import { FIELD_MESSAGES, FIX_FIELDS_MESSAGE, LIMITS } from '../../src/lib/enquiryValidation.js';
import { ENQUIRY_URL } from './mockApi.js';

export { FIELD_MESSAGES, FIX_FIELDS_MESSAGE, LIMITS, MESSAGES };

export const HELPLINE = '1800-890-9195';

export const BUSINESS_PAGES = Object.freeze([
  { path: '/insurance', interest: 'Insurance' },
  { path: '/mutual-funds', interest: 'Mutual Funds' },
  { path: '/loans', interest: 'Loans' },
  { path: '/real-estate', interest: 'Real Estate' },
  { path: '/web-digital', interest: 'Web and Digital' },
]);
export const INTERESTS = Object.freeze(BUSINESS_PAGES.map((p) => p.interest));

export const FORM_A = Object.freeze({
  id: 'Form A',
  path: '/insurance', // representative business page for cases that do not depend on the page
  button: 'Submit Enquiry',
  labels: { name: 'Full Name', mobile: 'Mobile Number', email: 'Email Address', interest: 'Interested in', message: 'Message' },
  order: ['name', 'mobile', 'email', 'interest', 'message'], // DOM and focus order
  required: ['name', 'mobile', 'email', 'message'],
  success: () => 'Thank you, we’ve received your enquiry. Our team will contact you shortly.',
});

export const FORM_B = Object.freeze({
  id: 'Form B',
  path: '/contact-us',
  button: 'Send Message',
  labels: { name: 'Your Name', email: 'Your Email', mobile: 'Mobile Number', subject: 'Subject', message: 'Message' },
  order: ['name', 'email', 'mobile', 'subject', 'message'],
  required: ['name', 'email', 'mobile', 'message'],
  success: (name) => `Thank you, ${name}! We’ve received your enquiry. Our team will contact you shortly.`,
});

export const FORMS = Object.freeze([FORM_A, FORM_B]);

/** Invented visitor; example.test is a reserved domain. */
export const VISITOR = Object.freeze({
  name: 'E2E Test Visitor',
  mobile: '9000000001',
  email: 'e2e.visitor@example.test',
  message: 'Automated browser test enquiry. Mocked API, never sent.',
});

/** The JSON body the form must send for `values` (already in their normalised form). */
export function expectedBody(spec, values = {}, interest = '') {
  const v = { ...VISITOR, ...values };
  return spec === FORM_A
    ? { name: v.name, mobile: v.mobile, email: v.email, interest: v.interest ?? interest, message: v.message }
    : { name: v.name, email: v.email, mobile: v.mobile, subject: v.subject ?? '', message: v.message };
}

/** Opens a page and returns helpers for its enquiry form. */
export async function openForm(page, spec, path = spec.path) {
  const response = await page.goto(path);
  // Found by its name field: the button's text changes while sending.
  const form = page.locator('form').filter({ has: page.getByLabel(spec.labels.name, { exact: true }) });
  await expect(form).toHaveCount(1);
  await expect(form.getByRole('button', { name: spec.button, exact: true })).toBeVisible();
  const field = (name) => form.getByLabel(spec.labels[name], { exact: true });
  const button = form.locator('button[type="submit"]');
  const status = form.getByRole('status');

  return {
    response,
    form,
    spec,
    field,
    button,
    status,
    /** Fills fields: a select gets selectOption, everything else fill(). */
    async fill(values) {
      for (const [name, value] of Object.entries(values)) {
        if (name === 'interest') await field(name).selectOption(value);
        else await field(name).fill(value);
      }
    },
    /** Fills a complete valid enquiry (VISITOR, with any overrides). */
    async fillValid(overrides = {}) {
      const { interest, ...rest } = { ...VISITOR, ...overrides };
      const values = Object.fromEntries(Object.entries(rest).filter(([name]) => name in spec.labels));
      await this.fill(values);
      if (interest !== undefined && spec === FORM_A) await field('interest').selectOption(interest);
    },
    async submit() {
      await button.click();
    },
    /** Current value of every field, by name. */
    async values() {
      const out = {};
      for (const name of spec.order) out[name] = await field(name).inputValue();
      return out;
    },
  };
}

/** The field is marked invalid, and its inline message is visible and linked to it. */
export async function expectFieldError(f, name, message) {
  const el = f.field(name);
  await expect(el, `${f.spec.id} ${name}`).toHaveAttribute('aria-invalid', 'true');
  await expect(el, `${f.spec.id} ${name}`).toHaveAccessibleDescription(message);
  const id = await el.getAttribute('aria-describedby');
  await expect(f.form.locator(`[id="${id}"]`)).toBeVisible();
  await expect(f.form.locator(`[id="${id}"]`)).toHaveText(message);
}

/** No field is marked invalid and no inline message is shown. */
export async function expectNoFieldErrors(f) {
  await expect(f.form.locator('[aria-invalid]')).toHaveCount(0);
  await expect(f.form.locator('.contact__error, .gt__error')).toHaveCount(0);
}

/** Exactly `count` enquiries were sent, each a JSON POST to the API. */
export function expectRequests(api, count) {
  expect(api.requests, 'enquiry requests sent').toHaveLength(count);
  for (const r of api.requests) {
    expect(r.method).toBe('POST');
    expect(r.url).toBe(ENQUIRY_URL);
    expect(r.headers['content-type']).toMatch(/^application\/json\b/);
  }
}
