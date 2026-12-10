// Build step that keeps CSP connect-src in dist/_headers in step with VITE_API_URL
// (config/apiCsp.js). Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { apiOrigin, addConnectSrc, apiCspPlugin } from '../config/apiCsp.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HEADERS = readFileSync(join(root, 'public', '_headers'), 'utf8');
const RENDER = 'https://advisor-group-mysql-api.onrender.com';

const cspLine = (text) => text.split('\n').find((l) => /^\s+Content-Security-Policy:/i.test(l));
const connectSrc = (text) => /connect-src ([^;]*)/.exec(cspLine(text))[1].trim().split(/\s+/);

test('apiOrigin: origin of an http(s) URL; anything else is null', () => {
  assert.equal(apiOrigin(RENDER), RENDER);
  assert.equal(apiOrigin(`${RENDER}/`), RENDER);
  assert.equal(apiOrigin(' https://api.example.com:8443/base/ '), 'https://api.example.com:8443');
  assert.equal(apiOrigin('http://localhost:5000'), 'http://localhost:5000');
  for (const bad of [undefined, null, '', '   ', 'not a url', 'ftp://x.example', 'javascript:alert(1)',
    'https://user:pw@api.example.com']) {
    assert.equal(apiOrigin(bad), null, String(bad));
  }
});

test('the current production API (Render) is already allowed: output is byte-identical', () => {
  const { text, changed } = addConnectSrc(HEADERS, RENDER);
  assert.equal(changed, false);
  assert.equal(text, HEADERS);
});

test('a new API origin is appended to connect-src only; everything else is unchanged', () => {
  const { text, changed } = addConnectSrc(HEADERS, 'https://api.example.com');
  assert.equal(changed, true);
  assert.deepEqual(connectSrc(text), ["'self'", RENDER, 'https://api.example.com']);
  const strip = (t) => t.split('\n').map((l) => (l === cspLine(t) ? l.replace(/connect-src [^;]*/, 'connect-src X') : l)).join('\n');
  assert.equal(strip(text), strip(HEADERS));
  assert.equal(addConnectSrc(text, 'https://api.example.com').changed, false, 'idempotent');
});

test('a policy without connect-src or without a CSP fails loudly', () => {
  assert.throws(() => addConnectSrc('/*\n  Content-Security-Policy: default-src \'self\'\n', RENDER), /no connect-src/);
  assert.throws(() => addConnectSrc('/*\n  X-Frame-Options: DENY\n', RENDER), /no Content-Security-Policy/);
});

function runPlugin(env) {
  const dir = mkdtempSync(join(tmpdir(), 'apicsp-'));
  try {
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist', '_headers'), HEADERS);
    const warnings = [];
    const plugin = apiCspPlugin({ log: { warn: (m) => warnings.push(m) } });
    assert.equal(plugin.apply, 'build');
    plugin.configResolved({ root: dir, build: { outDir: 'dist' }, env });
    plugin.closeBundle();
    return { out: readFileSync(join(dir, 'dist', '_headers'), 'utf8'), warnings };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('plugin: Render URL → dist/_headers identical to public/_headers, no warning', () => {
  const { out, warnings } = runPlugin({ VITE_API_URL: RENDER });
  assert.equal(out, HEADERS);
  assert.deepEqual(warnings, []);
});

test('plugin: a different API URL is added to connect-src in dist only', () => {
  const { out, warnings } = runPlugin({ VITE_API_URL: 'https://api.example.com/' });
  assert.deepEqual(connectSrc(out), ["'self'", RENDER, 'https://api.example.com']);
  assert.equal(warnings.length, 1);
  assert.equal(readFileSync(join(root, 'public', '_headers'), 'utf8'), HEADERS, 'public/_headers untouched');
});

test('plugin: missing or invalid VITE_API_URL leaves the policy unchanged and warns', () => {
  for (const env of [{}, { VITE_API_URL: 'not a url' }]) {
    const { out, warnings } = runPlugin(env);
    assert.equal(out, HEADERS);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /VITE_API_URL is missing or invalid/);
  }
});
