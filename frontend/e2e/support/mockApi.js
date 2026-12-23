// Mocked enquiry API for the browser tests. The E2E build sends enquiries to
// https://api.e2e.test/api/contact (a reserved test name that never resolves); these routes
// answer in the browser, so no enquiry ever leaves the machine.
// CORS mirrors backend-mysql/src/middlewares/publicCors.js: only the site's own origin is
// echoed back, preflights get 204, any other origin gets 403 without CORS headers.
import { E2E_API_ORIGIN } from './server.mjs';

export const API_ORIGIN = E2E_API_ORIGIN;
export const ENQUIRY_URL = `${API_ORIGIN}/api/contact`;

/** The backend's 201 answer (backend-mysql/src/routes/public.js). */
export const CREATED = Object.freeze({
  success: true,
  data: { id: '00000000-0000-4000-8000-0000000e2e01', createdAt: '2026-01-01T00:00:00.000Z' },
});

/** The backend's 400 answer (backend-mysql/src/lib/validation.js). */
export function validationFailed(errors) {
  return { success: false, message: 'Validation failed', errors, requestId: 'e2e-request' };
}

/** A promise with its resolve function: hold an answer until the test releases it. */
export function deferred() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function parse(text) {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Answers POST /api/contact for one page. Returns { requests }: every enquiry the page sent
 * (method, url, headers, body), preflights excluded.
 *
 * An answer is { status = 201, body = CREATED, contentType, delayMs, gate, abort }:
 *   body:    an object (sent as JSON) or a string (sent as it is; '' sends an empty body)
 *   gate:    a promise; the answer waits for it (see deferred())
 *   delayMs: wait before answering
 *   abort:   a Playwright network error code ('failed', 'connectionrefused', ...) instead of
 *            an answer
 * Pass one answer, or `answers: [...]` for successive requests (the last one repeats).
 */
export async function mockEnquiryApi(page, { siteOrigin, answers, ...single } = {}) {
  if (!siteOrigin) throw new Error('mockEnquiryApi: siteOrigin is required');
  const sequence = answers && answers.length > 0 ? answers : [single];
  const requests = [];
  await page.route(ENQUIRY_URL, async (route) => {
    const request = route.request();
    const origin = request.headers().origin;
    if (origin && origin !== siteOrigin) {
      return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ success: false, code: 'ORIGIN_NOT_ALLOWED' }) });
    }
    const cors = origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : { vary: 'Origin' };
    if (request.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'Content-Type', 'access-control-max-age': '600' },
      });
    }
    requests.push({ method: request.method(), url: request.url(), headers: request.headers(), body: parse(request.postData()) });
    const { status = 201, body = CREATED, contentType = 'application/json; charset=utf-8', delayMs = 0, gate, abort } =
      sequence[Math.min(requests.length - 1, sequence.length - 1)];
    if (gate) await gate;
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    try {
      if (abort) return await route.abort(abort);
      return await route.fulfill({
        status,
        headers: { ...cors, 'content-type': contentType },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
    } catch (err) {
      // The page may have gone (test finished) while the answer was held back.
      if (!/closed|Target|already handled/i.test(String(err && err.message))) throw err;
    }
  });
  return { requests };
}
