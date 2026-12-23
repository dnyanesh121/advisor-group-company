// X1–X6: browser XSS tests with harmless payloads (support/xss.js). Payloads only ever call a
// canary; the API is mocked and the network guard stays on. There is no admin UI in this
// repository, so rendering of stored enquiries is out of scope here (backend tests cover the
// API side: JSON-only answers, nosniff, a deny-all CSP and CSV formula escaping).
import { expect, test } from './support/fixtures.js';
import { expectProductionHeaders } from './support/headers.js';
import {
  FIX_FIELDS_MESSAGE,
  FIELD_MESSAGES,
  FORM_A,
  FORM_B,
  FORMS,
  MESSAGES,
  VISITOR,
  expectRequests,
  openForm,
} from './support/forms.js';
import { validationFailed } from './support/mockApi.js';
import { PAYLOADS, domSnapshot, expectNoExecution, expectPlainText, installCanaries } from './support/xss.js';

const ATTACKER = 'https://attacker.e2e.test';
const FIELDS = { [FORM_A.id]: ['name', 'message'], [FORM_B.id]: ['name', 'subject', 'message'] };

/**
 * Submits and waits until that submission is over: its request has reached the mock and the
 * button is back to normal. Rounds of a loop can show the same message as the round before,
 * so the message alone cannot tell that a new answer has arrived.
 */
async function submitRound(f, api, count) {
  await f.submit();
  await expect.poll(() => api.requests.length).toBe(count);
  await expect(f.button).toHaveText(f.spec.button);
  await expect(f.button).toBeEnabled();
}

/** Opens a form with the canaries in place and takes the DOM baseline. */
async function openWithCanaries(page, spec, path) {
  const watch = await installCanaries(page);
  const f = await openForm(page, spec, path);
  const before = await domSnapshot(page, f.form);
  return { f, watch, before };
}

test.describe('X1 payloads typed into the form are sent exactly as typed and shown as text', () => {
  for (const spec of FORMS) {
    for (const field of FIELDS[spec.id]) {
      test(`${spec.id} ${field}: ${PAYLOADS.length} payloads`, async ({ page, enquiryApi }) => {
        const api = await enquiryApi();
        const { f, watch, before } = await openWithCanaries(page, spec);
        for (const [i, [id, payload]] of PAYLOADS.entries()) {
          await f.fillValid({ [field]: payload });
          await expect(f.field(field), id).toHaveValue(payload);
          await submitRound(f, api, i + 1);
          await expect(f.status).toHaveText(spec.success(field === 'name' ? payload : VISITOR.name), { useInnerText: false });
          expectRequests(api, i + 1);
          expect(api.requests[i].body[field], id).toBe(payload);
          await expectNoExecution(page, f.form, before, watch);
        }
      });
    }
  }
});

test('X2 Form B: the success message shows each name payload as plain text', async ({ page, enquiryApi }) => {
  const api = await enquiryApi();
  const { f, watch, before } = await openWithCanaries(page, FORM_B);
  for (const [i, [id, payload]] of PAYLOADS.entries()) {
    await f.fillValid({ name: payload });
    await submitRound(f, api, i + 1);
    await expectPlainText(f.status, FORM_B.success(payload));
    expect(await f.status.evaluate((el) => el.innerHTML), id).not.toContain('<');
    await expectNoExecution(page, f.form, before, watch);
  }
});

test.describe('X3 server field-error messages are shown as text, never as markup', () => {
  for (const spec of FORMS) {
    test(`${spec.id}: under the field`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi({
        answers: PAYLOADS.map(([, payload]) => ({ status: 400, body: validationFailed([{ field: 'name', message: payload }]) })),
      });
      const { f, watch, before } = await openWithCanaries(page, spec);
      for (const [i, [id, payload]] of PAYLOADS.entries()) {
        await f.fillValid();
        await submitRound(f, api, i + 1);
        expectRequests(api, i + 1);
        const error = f.form.locator(`[id="${await f.field('name').getAttribute('aria-describedby')}"]`);
        await expectPlainText(error, payload);
        await expect(f.field('name'), id).toHaveAccessibleDescription(payload.replace(/\s+/g, ' ').trim());
        await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE);
        await expectNoExecution(page, f.form, before, watch);
        await f.field('name').fill(VISITOR.name); // clears the error before the next round
      }
    });

    const missing = spec === FORM_A ? { field: 'subject', label: 'Subject' } : { field: 'interest', label: 'Interested in' };
    test(`${spec.id}: in the status line (error for ${missing.field}, a field the form does not have)`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi({
        answers: PAYLOADS.map(([, payload]) => ({ status: 400, body: validationFailed([{ field: missing.field, message: payload }]) })),
      });
      const { f, watch, before } = await openWithCanaries(page, spec);
      for (const [i, [, payload]] of PAYLOADS.entries()) {
        await f.fillValid();
        await submitRound(f, api, i + 1);
        await expectPlainText(f.status, `${MESSAGES.validation} ${missing.label}: ${payload.replace(/\.?$/, '.')}`);
        await expectNoExecution(page, f.form, before, watch);
      }
    });
  }
});

test.describe('X4 other error answers carrying payloads show only the site\'s fixed text', () => {
  const statuses = [
    [429, 'rateLimit'],
    [500, 'server'],
    [503, 'unavailable'],
    [403, 'forbidden'],
    [413, 'tooLarge'],
  ];
  // The same payloads as JSON fields and as a raw HTML error page.
  const bodies = (payload) => [
    { success: false, message: payload, error: payload, errors: [{ field: 'name', message: payload }], requestId: payload },
    `<!doctype html><title>${payload}</title><h1>${payload}</h1>`,
  ];
  for (const spec of FORMS) {
    for (const [status, key] of statuses) {
      test(`${spec.id}: ${status}`, async ({ page, enquiryApi }) => {
        const answers = PAYLOADS.flatMap(([, payload]) =>
          bodies(payload).map((body) => ({ status, body, contentType: typeof body === 'string' ? 'text/html' : 'application/json' })),
        );
        const api = await enquiryApi({ answers });
        const { f, watch, before } = await openWithCanaries(page, spec);
        for (const [i, answer] of answers.entries()) {
          const payload = PAYLOADS[Math.floor(i / 2)][1];
          await f.fillValid();
          await submitRound(f, api, i + 1);
          await expectPlainText(f.status, MESSAGES[key]);
          const pageText = await page.evaluate(() => document.body.textContent);
          expect(pageText, `${typeof answer.body} body`).not.toContain(payload);
          await expect(f.form.locator('[aria-invalid="true"]')).toHaveCount(0);
          await expectNoExecution(page, f.form, before, watch);
        }
      });
    }
  }
});

test.describe('X5 DOM integrity across a whole session of payloads', () => {
  for (const spec of FORMS) {
    test(`${spec.id}: payloads in every text field at once, through refusal, server error and success`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi({ answers: [{ status: 500, body: { message: PAYLOADS[0][1] } }, { status: 201 }] });
      const { f, watch, before } = await openWithCanaries(page, spec);
      expect(before.inlineHandlers, 'inline handlers on the page before any input').toStrictEqual([]);
      expect(before.scriptUrls).toStrictEqual([]);
      expect(before.formDangerous).toStrictEqual([]);

      // Refused by the browser: an email-shaped payload is answered with the fixed message.
      await f.fillValid({ email: `"><img src=x onerror="__xssHit('email')">@example.test` });
      await f.submit();
      await expectPlainText(f.form.locator(`[id="${await f.field('email').getAttribute('aria-describedby')}"]`), FIELD_MESSAGES.emailInvalid);
      expectRequests(api, 0);
      await expectNoExecution(page, f.form, before, watch);

      const values = Object.fromEntries(FIELDS[spec.id].map((field, i) => [field, PAYLOADS[(i * 4) % PAYLOADS.length][1]]));
      await f.fillValid({ ...values, email: VISITOR.email });
      await submitRound(f, api, 1); // 500
      await expect(f.status).toHaveText(MESSAGES.server);
      await expectNoExecution(page, f.form, before, watch);
      await submitRound(f, api, 2); // 201
      await expect(f.status).toHaveText(spec.success(values.name), { useInnerText: false });
      expectRequests(api, 2);
      for (const [field, payload] of Object.entries(values)) expect(api.requests[1].body[field]).toBe(payload);
      await expectNoExecution(page, f.form, before, watch);
    });
  }
});

test.describe('X6 the Content-Security-Policy is sent and enforced by the browser', () => {
  for (const spec of FORMS) {
    test.describe(`${spec.path}`, () => {
      test('served in the header with no unsafe script sources, not weakened by a meta tag', async ({ page }) => {
        const f = await openForm(page, spec);
        expectProductionHeaders(f.response, spec.path);
        const csp = f.response.headers()['content-security-policy'];
        const scriptSrc = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src '));
        expect(scriptSrc).toBe("script-src 'self'");
        expect(csp).not.toMatch(/'unsafe-inline'|'unsafe-eval'|'unsafe-hashes'|data:\s*;?\s*$|\*/);
        await expect(page.locator('meta[http-equiv="Content-Security-Policy" i]')).toHaveCount(0);
      });

      // Each attempt runs inside the page; the browser must refuse it and report the directive.
      const attempts = [
        ['an inline <script> added to the page', 'script-src-elem', () => {
          const s = document.createElement('script');
          s.textContent = "__xssHit('inline-script')";
          document.body.append(s);
        }],
        ['an inline event-handler attribute', 'script-src-attr', () => {
          const img = document.createElement('img');
          img.setAttribute('onerror', "__xssHit('handler-attribute')");
          img.src = 'data:,not-an-image';
          document.body.append(img);
        }],
        ['a javascript: link', 'script-src-elem', () => {
          const a = document.createElement('a');
          a.href = "javascript:__xssHit('javascript-url')";
          document.body.append(a);
          a.click();
        }],
        ['a script from another site', 'script-src-elem', () => {
          const s = document.createElement('script');
          s.src = 'https://attacker.e2e.test/x.js';
          document.body.append(s);
        }],
        ['code from a string (setTimeout with a string, like eval)', 'script-src', () => {
          setTimeout("__xssHit('string-eval')", 0); // eslint-disable-line no-implied-eval
        }],
        ['an inline <style> element', 'style-src-elem', () => {
          const s = document.createElement('style');
          s.textContent = 'body { display: none }';
          document.head.append(s);
        }],
        ['a request to another site', 'connect-src', () => fetch('https://attacker.e2e.test/collect').catch(() => {})],
        ['a form posting to another site', 'form-action', () => {
          const form = document.createElement('form');
          form.method = 'post';
          form.action = 'https://attacker.e2e.test/collect';
          document.body.append(form);
          form.submit();
        }],
        ['a <base> pointing to another site', 'base-uri', () => {
          const b = document.createElement('base');
          b.href = 'https://attacker.e2e.test/';
          document.head.append(b);
        }],
        ['an <object> plug-in', 'object-src', () => {
          const o = document.createElement('object');
          o.data = 'https://attacker.e2e.test/x.swf';
          document.body.append(o);
        }],
        ['a frame from another site', 'frame-src', () => {
          const frame = document.createElement('iframe');
          frame.src = 'https://attacker.e2e.test/';
          document.body.append(frame);
        }],
      ];
      for (const [label, directive, attempt] of attempts) {
        test(`blocks ${label} (${directive})`, async ({ page }) => {
          await installCanaries(page);
          const f = await openForm(page, spec);
          const url = page.url();
          const formClass = await f.form.evaluate((el) => el.className.split(' ')[0]);
          await page.evaluate(attempt);
          await expect.poll(() => page.evaluate(() => window.__xss.csp.map((v) => v.directive))).toContain(directive);
          await page.waitForTimeout(200);
          const record = await page.evaluate(() => ({ hits: [...window.__xss.hits], csp: [...window.__xss.csp] }));
          expect(record.hits, 'blocked code must not run').toStrictEqual([]);
          expect(record.csp.every((v) => v.directive === directive), JSON.stringify(record.csp)).toBe(true);
          // Read inside the page: after a refused form post Playwright keeps waiting for a
          // navigation that the browser never makes, so locators would wait in vain.
          const state = await page.evaluate((formClass) => ({
            url: location.href,
            bodyShown: getComputedStyle(document.body).display !== 'none',
            formShown: Boolean(document.querySelector(`form.${formClass}`)?.getBoundingClientRect().height),
          }), formClass);
          expect(state).toStrictEqual({ url, bodyShown: true, formShown: true });
        });
      }

      test('cannot be framed by another page (frame-ancestors / X-Frame-Options)', async ({ page, baseURL }) => {
        await page.setContent(`<iframe title="embedding attempt" src="${baseURL}${spec.path}"></iframe>`);
        const frame = page.frameLocator('iframe');
        await page.waitForTimeout(1000);
        const child = page.frames().find((fr) => fr !== page.mainFrame());
        expect(child.url(), 'the frame shows the browser error page').not.toBe(`${baseURL}${spec.path}`);
        await expect(frame.locator('#root')).toHaveCount(0);
      });
    });
  }
});

test('X6 the guard also sees no request to the attacker host', async ({ page, network }) => {
  await installCanaries(page);
  await openForm(page, FORM_B);
  await page.evaluate(() => fetch('https://attacker.e2e.test/collect').catch(() => {}));
  await page.waitForTimeout(300);
  expect([...network.unexpected, ...network.production].filter((u) => u.startsWith(ATTACKER))).toStrictEqual([]);
});
