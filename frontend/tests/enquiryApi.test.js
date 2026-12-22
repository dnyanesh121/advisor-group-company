// Shared enquiry API client. Fake HTTP only: these tests never contact a server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnquiryClient, MESSAGES, normalizeBaseUrl, REQUEST_TIMEOUT_MS, SLOW_NOTICE_MS } from '../src/lib/enquiryApi.js';

const silent = { error() {} };
const fake = (respond) => {
  const calls = [];
  return { calls, post: async (...args) => (calls.push(args), respond(...args)) };
};
const client = (http, extra = {}) => createEnquiryClient({ baseUrl: 'http://api.test/', http, logger: silent, ...extra });
const BODY = { name: ' Asha ', mobile: '9876543210', email: 'asha@example.com', message: 'Hi' };

test('base URL: trailing slashes removed; missing or invalid URLs refused', () => {
  assert.equal(normalizeBaseUrl('http://localhost:5000//'), 'http://localhost:5000');
  for (const bad of [undefined, '', ' ', 'ftp://x', 'not a url', 'https://u:p@x']) assert.equal(normalizeBaseUrl(bad), null);
});

test('no URL configured: nothing is sent and a clear error is returned', async () => {
  const http = fake(() => assert.fail('must not send'));
  assert.equal((await client(http, { baseUrl: '' }).submitEnquiry(BODY)).kind, 'config');
  assert.equal((await client(http, { baseUrl: undefined, isProd: true }).submitEnquiry(BODY)).message, MESSAGES.config);
  assert.equal(http.calls.length, 0);
});

test('201: posts JSON to /api/contact with a timeout and returns the id', async () => {
  const http = fake(() => ({ status: 201, data: { success: true, data: { id: 'abc', createdAt: 'x' } } }));
  assert.deepEqual(await client(http).submitEnquiry(BODY), { ok: true, id: 'abc' });
  const [url, body, opts] = http.calls[0];
  assert.equal(url, 'http://api.test/api/contact');
  assert.equal(body.name, 'Asha');
  assert.equal(opts.headers['Content-Type'], 'application/json');
  assert.ok(opts.timeout > 0);
});

test('400: field errors are passed through for inline display (known fields only)', async () => {
  const data = { success: false, message: 'Validation failed', errors: [
    { field: 'email', message: 'Email is required' },
    { field: 'mobile', message: 'Enter a valid mobile number' },
    { field: 'internal', message: 'not shown' },
  ] };
  const r = await client(fake(() => ({ status: 400, data }))).submitEnquiry(BODY);
  assert.equal(r.kind, 'validation');
  assert.deepEqual(r.fieldErrors, data.errors.slice(0, 2));
  assert.ok(!r.message.includes('not shown'));
});

test('429, 403, 413, 5xx, timeout and network errors map to safe messages', async () => {
  assert.equal((await client(fake(() => ({ status: 429, data: {} }))).submitEnquiry(BODY)).message, MESSAGES.rateLimit);
  assert.equal((await client(fake(() => ({ status: 403, data: {} }))).submitEnquiry(BODY)).message, MESSAGES.forbidden);
  assert.equal((await client(fake(() => ({ status: 413, data: {} }))).submitEnquiry(BODY)).message, MESSAGES.tooLarge);
  assert.equal((await client(fake(() => ({ status: 500, data: { message: 'Internal server error' } }))).submitEnquiry(BODY)).message, MESSAGES.server);
  const throwing = (code) => ({ post: async () => { throw Object.assign(new Error('x'), { code }); } });
  assert.equal((await client(throwing('ECONNABORTED')).submitEnquiry(BODY)).kind, 'timeout');
  assert.equal((await client(throwing('ERR_NETWORK')).submitEnquiry(BODY)).kind, 'network');
});

test('503 (database unavailable, B4): its own message, never the server text; other 5xx keep the generic one', async () => {
  const r = await client(fake(() => ({ status: 503, data: { code: 'DB_UNAVAILABLE', message: 'Service temporarily unavailable. Please try again shortly.' } }))).submitEnquiry(BODY);
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'unavailable');
  assert.equal(r.message, MESSAGES.unavailable);
  assert.match(MESSAGES.unavailable, /try again/);
  assert.equal((await client(fake(() => ({ status: 502, data: {} }))).submitEnquiry(BODY)).kind, 'server');
  assert.equal((await client(fake(() => ({ status: 504, data: {} }))).submitEnquiry(BODY)).kind, 'server');
});

test('429: the fixed rate-limit message is always shown; the server message is ignored (8.3)', async () => {
  for (const data of [
    { message: '<img src=x onerror=alert(1)>' },
    { message: 'Call 0000000000 now to unlock your account' },
    { message: 'Too many requests' },
    { message: 42 },
    {},
    null,
    'plain text body',
  ]) {
    const r = await client(fake(() => ({ status: 429, data }))).submitEnquiry(BODY);
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'rate_limit');
    assert.equal(r.message, MESSAGES.rateLimit);
    assert.deepEqual(r.fieldErrors, []);
  }
});

// ---------------------------------------------------------------- W2: slow API (Render cold start)

test('W2: the request waits up to 60 s by default, and the slow notice comes after 8 s', async () => {
  assert.equal(REQUEST_TIMEOUT_MS, 60000);
  assert.equal(SLOW_NOTICE_MS, 8000);
  const http = fake(() => ({ status: 201, data: { success: true, data: { id: 'abc' } } }));
  await client(http).submitEnquiry(BODY);
  assert.equal(http.calls[0][2].timeout, 60000);
});

test('W2: a timeout, a network error or a 5xx is reported once and never retried automatically', async () => {
  for (const respond of [
    () => { throw Object.assign(new Error('x'), { code: 'ECONNABORTED' }); },
    () => { throw Object.assign(new Error('x'), { code: 'ERR_NETWORK' }); },
    () => ({ status: 502, data: '<html>Bad Gateway</html>' }),
  ]) {
    const http = fake(respond);
    const r = await client(http).submitEnquiry(BODY);
    assert.equal(r.ok, false);
    assert.equal(http.calls.length, 1, 'exactly one request');
  }
});

test('W2: timeout, network and server messages say the details are kept and give the helpline', () => {
  for (const key of ['timeout', 'network', 'server']) {
    assert.match(MESSAGES[key], /Your details are still in the form/, key);
    assert.match(MESSAGES[key], /call us on 1800-890-9195\.$/, key);
    assert.doesNotMatch(MESSAGES[key], /internet connection|check your connection/, `${key} must not blame the visitor`);
  }
  assert.equal(
    MESSAGES.timeout,
    "We couldn't confirm your enquiry because our server took too long to respond. Your details are still in the form. You can try sending your enquiry again, or call us on 1800-890-9195.",
  );
  assert.equal(MESSAGES.network, "We couldn't reach our enquiry service. Your details are still in the form. Please try again in a minute, or call us on 1800-890-9195.");
  assert.equal(
    MESSAGES.server,
    'Something went wrong on our side and your enquiry was not confirmed. Your details are still in the form. Please try again in a minute, or call us on 1800-890-9195.',
  );
  assert.equal(
    MESSAGES.slow,
    "Still sending… Our server can take up to a minute to respond if it hasn't been used for a while. Please keep this page open.",
  );
});
