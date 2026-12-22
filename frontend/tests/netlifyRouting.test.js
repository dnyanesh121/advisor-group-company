// How Netlify answers requests with public/_redirects and public/_headers. Run with `npm test`.
// A small model of Netlify's documented rules: a file that exists is served as is (the rules
// in _redirects are not forced, so they never shadow a file); otherwise the first matching
// rule applies; every _headers block whose path matches is added to the response, whatever
// its status. The deploy-preview check of the real behaviour is in the PR that added this.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');

const SECURITY_HEADERS = [
  'content-security-policy',
  'x-frame-options',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
  'cross-origin-opener-policy',
  'strict-transport-security',
];
// Netlify's own value when _headers sets no Cache-Control (seen on the live site).
const NETLIFY_DEFAULT_CACHE = 'public,max-age=0,must-revalidate';

// A published build: the public/ files plus Vite's hashed output.
const FILES = new Set([
  '/index.html',
  '/robots.txt',
  '/sitemap.xml',
  '/assets/index-C4YzIn5t.js',
  '/assets/index-DH3JAxGi.css',
  '/assets/logonew-DTjHvXX2.png',
]);

const matches = (pattern, path) => (pattern.endsWith('/*') ? path.startsWith(pattern.slice(0, -1)) : pattern === path);

function parseRedirects(text) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [from, to, status] = l.split(/\s+/);
      return { from, to, status: Number(status) };
    });
}

function parseHeaders(text) {
  const blocks = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) blocks.push({ path: raw.trim(), headers: {} });
    else {
      const i = raw.indexOf(':');
      blocks.at(-1).headers[raw.slice(0, i).trim().toLowerCase()] = raw.slice(i + 1).trim();
    }
  }
  return blocks;
}

const redirects = parseRedirects(read('public', '_redirects'));
const headerBlocks = parseHeaders(read('public', '_headers'));

/** { status, body, headers } for a GET of `path`; body is the file served or 'netlify-404'. */
function serve(path) {
  let status;
  let body;
  if (FILES.has(path)) [status, body] = [200, path];
  else if (path === '/' && FILES.has('/index.html')) [status, body] = [200, '/index.html'];
  else {
    const rule = redirects.find((r) => matches(r.from, path));
    if (!rule) [status, body] = [404, 'netlify-404'];
    else [status, body] = [rule.status, FILES.has(rule.to) ? rule.to : 'netlify-404'];
  }
  const headers = { 'cache-control': NETLIFY_DEFAULT_CACHE };
  for (const block of headerBlocks) if (matches(block.path, path)) Object.assign(headers, block.headers);
  return { status, body, headers };
}

function assertSecurityHeaders(res, path) {
  const all = headerBlocks.find((b) => b.path === '/*').headers;
  for (const h of SECURITY_HEADERS) assert.equal(res.headers[h], all[h], `${path}: ${h}`);
}

test('existing JS, CSS and image assets: 200, the file, cached one day, all security headers', () => {
  for (const path of ['/assets/index-C4YzIn5t.js', '/assets/index-DH3JAxGi.css', '/assets/logonew-DTjHvXX2.png']) {
    const res = serve(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.body, path);
    assert.equal(res.headers['cache-control'], 'public, max-age=86400', path);
    assertSecurityHeaders(res, path);
  }
});

test('missing JS, CSS and image assets: 404, not index.html, never cached as immutable', () => {
  for (const path of ['/assets/missing-AbCd1234.js', '/assets/missing-AbCd1234.css', '/assets/missing-AbCd1234.png', '/assets/']) {
    const res = serve(path);
    assert.equal(res.status, 404, path);
    assert.notEqual(res.body, '/index.html', `${path} must not get the SPA page`);
    const cache = res.headers['cache-control'];
    assert.ok(!/immutable/i.test(cache), `${path}: ${cache}`);
    const maxAge = Number(/max-age=(\d+)/.exec(cache)?.[1] ?? 0);
    assert.ok(maxAge <= 86400, `${path}: a 404 may be cached for at most a day (${cache})`);
    assertSecurityHeaders(res, path);
  }
});

test('page routes get the SPA (index.html, 200) with the default revalidating cache', () => {
  const routes = [...read('src', 'App.jsx').matchAll(/<Route path=['"]([^'"]+)['"]/g)]
    .map((m) => m[1])
    .filter((p) => p !== '*')
    .map((p) => (p.startsWith('/') ? p : `/${p}`));
  assert.ok(routes.includes('/insurance'));
  for (const path of ['/', ...routes]) {
    const res = serve(path);
    assert.deepEqual([res.status, res.body], [200, '/index.html'], path);
    assert.equal(res.headers['cache-control'], NETLIFY_DEFAULT_CACHE, path);
    assertSecurityHeaders(res, path);
  }
});

test('an unknown page gets the SPA, whose catch-all route shows the app 404 page', () => {
  const res = serve('/no-such-page');
  assert.deepEqual([res.status, res.body], [200, '/index.html']);
  assert.equal(res.headers['cache-control'], NETLIFY_DEFAULT_CACHE);
  assert.match(read('src', 'App.jsx'), /<Route path='\*' element=\{<NotFound \/>\} \/>/);
});

test('robots.txt and sitemap.xml are served as files with the default revalidating cache', () => {
  for (const path of ['/robots.txt', '/sitemap.xml']) {
    const res = serve(path);
    assert.deepEqual([res.status, res.body], [200, path]);
    assert.equal(res.headers['cache-control'], NETLIFY_DEFAULT_CACHE, path);
    assertSecurityHeaders(res, path);
  }
});
