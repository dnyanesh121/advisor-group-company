// Netlify security headers (public/_headers). Run with `npm test`.
// Checks that the headers exist, that the Content-Security-Policy stays strict, and that every
// external origin the site really uses (fonts, the map embed, the enquiry API) is still allowed,
// so a tightened policy can never silently break the site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const API_ORIGIN = 'https://advisor-group-mysql-api.onrender.com';

/** Parses Netlify's _headers format into { path: { header: value } }. */
function parseHeaders(text) {
  const rules = {};
  let current = null;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = raw.trim();
      rules[current] = {};
      continue;
    }
    const idx = raw.indexOf(':');
    assert.ok(current && idx > 0, `header line outside a path block: ${raw}`);
    rules[current][raw.slice(0, idx).trim().toLowerCase()] = raw.slice(idx + 1).trim();
  }
  return rules;
}

function parseCsp(value) {
  const directives = {};
  for (const part of value.split(';').map((p) => p.trim()).filter(Boolean)) {
    const [name, ...sources] = part.split(/\s+/);
    directives[name] = sources;
  }
  return directives;
}

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.(jsx?|css)$/.test(name) ? [p] : [];
  });
}

const rules = parseHeaders(readFileSync(join(root, 'public', '_headers'), 'utf8'));
const all = rules['/*'] || {};
const csp = parseCsp(all['content-security-policy'] || '');
const src = sourceFiles(join(root, 'src')).map((f) => readFileSync(f, 'utf8')).join('\n');

test('_headers has the security block for every path and only a cache block for /assets/*', () => {
  assert.deepEqual(Object.keys(rules), ['/*', '/assets/*']);
  assert.deepEqual(rules['/assets/*'], { 'cache-control': 'public, max-age=86400' });
  // Netlify also sends it with the 404 for a missing asset: never cache that for long.
  for (const block of Object.values(rules)) {
    for (const value of Object.values(block)) assert.ok(!/immutable/i.test(value), 'no immutable caching');
  }
  // Every other file (index.html, robots.txt, sitemap.xml, ...) keeps Netlify's revalidating default.
  assert.equal(all['cache-control'], undefined);
});

test('only content-hashed Vite output lives in /assets/, so caching them is safe', () => {
  // Default Vite names: assets/[name]-[hash][extname]. A config that renames them, moves
  // them, or a public/assets folder (copied without hashes) would break that.
  const vite = readFileSync(join(root, 'vite.config.js'), 'utf8');
  for (const option of ['assetsDir', 'assetFileNames', 'entryFileNames', 'chunkFileNames', 'publicDir']) {
    assert.ok(!vite.includes(option), `vite.config.js sets ${option}`);
  }
  assert.ok(!readdirSync(join(root, 'public')).includes('assets'), 'public/assets would be cached without hashes');
});

test('baseline security headers are set', () => {
  assert.equal(all['x-frame-options'], 'DENY');
  assert.equal(all['x-content-type-options'], 'nosniff');
  assert.equal(all['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.equal(all['cross-origin-opener-policy'], 'same-origin');
  assert.match(all['strict-transport-security'], /^max-age=31536000$/);
  for (const feature of ['camera', 'microphone', 'geolocation', 'payment']) {
    assert.match(all['permissions-policy'], new RegExp(`\\b${feature}=\\(\\)`));
  }
});

test('CSP is strict: no inline or eval script, no plugins, no framing, no base or form hijack', () => {
  assert.deepEqual(csp['default-src'], ["'self'"]);
  assert.deepEqual(csp['script-src'], ["'self'"]);
  assert.deepEqual(csp['object-src'], ["'none'"]);
  assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
  assert.deepEqual(csp['base-uri'], ["'self'"]);
  assert.deepEqual(csp['form-action'], ["'self'"]);
  assert.ok('upgrade-insecure-requests' in csp);
  const everySource = Object.values(csp).flat();
  for (const unsafe of ["'unsafe-inline'", "'unsafe-eval'", '*', 'http:', 'https:']) {
    assert.ok(!everySource.includes(unsafe), `CSP must not allow ${unsafe}`);
  }
});

test('CSP allows every Google Fonts stylesheet the CSS imports, and the font files', () => {
  const imports = [...src.matchAll(/@import\s+url\(\s*['"]?(https:\/\/[^/'")]+)/g)].map((m) => m[1]);
  assert.ok(imports.length > 0, 'expected the Google Fonts @import');
  for (const origin of new Set(imports)) assert.ok(csp['style-src'].includes(origin), `style-src lacks ${origin}`);
  assert.ok(csp['font-src'].includes('https://fonts.gstatic.com'));
});

test('CSP allows the Google Maps embed on the Contact Us page (and its redirect host)', () => {
  const maps = [...src.matchAll(/["'](https:\/\/[^/"']+)\/maps\?[^"']*output=embed/g)].map((m) => m[1]);
  assert.ok(maps.length > 0, 'expected the Google Maps embed URL');
  for (const origin of new Set(maps)) assert.ok(csp['frame-src'].includes(origin), `frame-src lacks ${origin}`);
  assert.ok(csp['frame-src'].includes('https://www.google.com'));
});

test('CSP lets the enquiry forms reach the production API, and nothing else cross-origin', () => {
  assert.deepEqual(csp['connect-src'], ["'self'", API_ORIGIN]);
});

test('_redirects: missing /assets/ files are a 404, then the unchanged SPA fallback', () => {
  // Order matters: Netlify uses the first matching rule for a path that is not a file.
  assert.deepEqual(readFileSync(join(root, 'public', '_redirects'), 'utf8').trim().split('\n'), [
    '/assets/*    /404.html     404',
    '/*    /index.html   200',
  ]);
});
