// The response headers the site must be served with: those of public/_headers (the file
// Netlify uses in production), with the test API origin added to connect-src, which is the
// only change the build step (config/apiCsp.js) may make.
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { API_ORIGIN } from './mockApi.js';
import { headersFor, parseHeaders } from './server.mjs';

const PRODUCTION_HEADERS = parseHeaders(readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8'));

// apiOrigin null: the build had no API (dist-e2e-noapi), so the CSP is public/_headers' own.
export function expectedHeaders(path, { apiOrigin = API_ORIGIN } = {}) {
  const headers = headersFor(PRODUCTION_HEADERS, path);
  const csp = headers['content-security-policy'];
  if (!/(^|;\s*)connect-src [^;]+/.test(csp || '')) throw new Error('public/_headers: no connect-src in the CSP');
  if (apiOrigin) headers['content-security-policy'] = csp.replace(/(^|;\s*)(connect-src [^;]+)/, `$1$2 ${apiOrigin}`);
  return headers;
}

/** Asserts the page response carries every production header, with the exact values. */
export function expectProductionHeaders(response, path, options) {
  expect(response, `no response for ${path}`).toBeTruthy();
  const actual = response.headers();
  const expected = expectedHeaders(path, options);
  expect(Object.keys(expected).length).toBeGreaterThanOrEqual(7);
  for (const [name, value] of Object.entries(expected)) {
    expect(actual[name], `${name} on ${path}`).toBe(value);
  }
}
