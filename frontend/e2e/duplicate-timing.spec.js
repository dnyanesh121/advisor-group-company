// D1–D4: one enquiry per submission however the visitor submits, the sending state, the
// 8-second "still sending" notice (simulated time) and resending after an error.
import { expect, test } from './support/fixtures.js';
import { installSimulatedTime, pauseTime } from './support/clock.js';
import {
  BUSINESS_PAGES,
  FORM_A,
  FORM_B,
  FORMS,
  MESSAGES,
  VISITOR,
  expectRequests,
  expectedBody,
  openForm,
} from './support/forms.js';
import { deferred } from './support/mockApi.js';

const SENDING = 'Sending…';

test.describe('D1 only one enquiry is sent while one is in progress', () => {
  const cases = [...BUSINESS_PAGES.map((p) => [FORM_A, p]), [FORM_B, { path: FORM_B.path, interest: '' }]];
  for (const [spec, { path, interest }] of cases) {
    test(`${spec.id} on ${path}: double click, Enter, repeated submit events`, async ({ page, enquiryApi }) => {
      const answer = deferred();
      const api = await enquiryApi({ gate: answer.promise });
      const f = await openForm(page, spec, path);
      await f.fillValid();

      await f.button.dblclick();
      await expect.poll(() => api.requests.length).toBe(1);
      await expect(f.button).toBeDisabled();
      await f.button.click({ force: true }); // a click on the disabled button
      await f.field('message').press('Enter'); // a newline in the message, not a submit
      await f.field('name').press('Enter'); // implicit submission from a text field
      await f.form.evaluate((form) => form.requestSubmit());
      await page.waitForTimeout(300); // give any extra request time to appear
      expectRequests(api, 1);

      answer.release();
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      expectRequests(api, 1);
      expect(api.requests[0].body).toStrictEqual(expectedBody(spec, {}, interest));
    });
  }

  for (const spec of FORMS) {
    test(`${spec.id}: three submit events in the same moment (before the page re-renders) send one`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi({ delayMs: 200 });
      const f = await openForm(page, spec);
      await f.fillValid();
      await f.form.evaluate((form) => {
        form.requestSubmit();
        form.requestSubmit();
        form.requestSubmit();
      });
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      await page.waitForTimeout(300);
      expectRequests(api, 1);
    });
  }
});

test.describe('D2 the sending state', () => {
  for (const spec of FORMS) {
    for (const outcome of ['success', 'error']) {
      test(`${spec.id}: button disabled and "${SENDING}" while waiting, ready again after ${outcome}`, async ({ page, enquiryApi }) => {
        const answer = deferred();
        const api = await enquiryApi({ gate: answer.promise, status: outcome === 'success' ? 201 : 500 });
        const f = await openForm(page, spec);
        await f.fillValid();
        const typed = await f.values();
        await f.submit();

        await expect(f.button).toBeDisabled();
        await expect(f.button).toHaveText(SENDING);
        await expect(f.status).toHaveText('');
        expect(await f.values(), 'values untouched while sending').toStrictEqual(typed);

        answer.release();
        await expect(f.status).toHaveText(outcome === 'success' ? spec.success(VISITOR.name) : MESSAGES.server);
        await expect(f.button).toBeEnabled();
        await expect(f.button).toHaveText(spec.button);
        expectRequests(api, 1);
      });
    }
  }
});

test.describe('D3 the "still sending" notice after 8 s (simulated time)', () => {
  for (const spec of FORMS) {
    for (const outcome of ['success', 'error']) {
      test(`${spec.id}: not before 8 000 ms, shown at 8 000 ms, replaced by the ${outcome} message`, async ({ page, enquiryApi }) => {
        await installSimulatedTime(page);
        const answer = deferred();
        const api = await enquiryApi({ gate: answer.promise, status: outcome === 'success' ? 201 : 503 });
        const f = await openForm(page, spec);
        await pauseTime(page);
        await f.fillValid();
        await f.submit();
        await expect.poll(() => api.requests.length).toBe(1);

        await page.clock.runFor(7_999);
        await expect(f.status).toHaveText('');
        await page.clock.runFor(1);
        await expect(f.status).toHaveText(MESSAGES.slow);
        await expect(f.button).toBeDisabled();
        await page.clock.runFor(20_000);
        await expect(f.status).toHaveText(MESSAGES.slow); // stays while waiting

        answer.release();
        await expect(f.status).toHaveText(outcome === 'success' ? spec.success(VISITOR.name) : MESSAGES.unavailable);
        await expect(f.button).toBeEnabled();
        // The notice does not come back after the answer.
        await page.clock.runFor(60_000);
        await expect(f.status).not.toHaveText(MESSAGES.slow);
        expectRequests(api, 1);
      });
    }

    test(`${spec.id}: a quick answer never shows the notice`, async ({ page, enquiryApi }) => {
      await installSimulatedTime(page);
      const api = await enquiryApi();
      const f = await openForm(page, spec);
      await pauseTime(page);
      await f.fillValid();
      await f.submit();
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      await page.clock.runFor(10_000);
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      expectRequests(api, 1);
    });
  }
});

test.describe('D4 after an error the same enquiry can be sent again', () => {
  const firstAnswers = [
    ['500', { status: 500 }, MESSAGES.server],
    ['429', { status: 429 }, MESSAGES.rateLimit],
    ['network failure', { abort: 'failed' }, MESSAGES.network],
  ];
  for (const spec of FORMS) {
    for (const [label, first, message] of firstAnswers) {
      test(`${spec.id}: ${label}, then a resend succeeds with the same body`, async ({ page, enquiryApi }) => {
        const api = await enquiryApi({ answers: [first, { status: 201 }] });
        const f = await openForm(page, spec);
        await f.fillValid();
        await f.submit();
        await expect(f.status).toHaveText(message);
        expectRequests(api, 1);

        await f.submit(); // no retyping: the values are still there
        await expect(f.status).toHaveText(spec.success(VISITOR.name));
        expectRequests(api, 2);
        expect(api.requests[1].body).toStrictEqual(api.requests[0].body);
        expect(api.requests[0].body).toStrictEqual(expectedBody(spec, {}, spec === FORM_A ? 'Insurance' : ''));
      });
    }
  }
});
