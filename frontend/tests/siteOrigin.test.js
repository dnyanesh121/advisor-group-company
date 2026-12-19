// Build step that points dist/robots.txt and dist/sitemap.xml at VITE_SITE_ORIGIN
// (config/siteOrigin.js). Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { siteOrigin, retarget, siteOriginPlugin, SEO_FILES } from '../config/siteOrigin.js';
import { SITE_ORIGIN } from '../src/config/seo.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const quiet = { warn() {} };

function build(value) {
  const dir = mkdtempSync(join(tmpdir(), 'site-origin-'));
  for (const f of SEO_FILES) writeFileSync(join(dir, f), readFileSync(join(root, 'public', f), 'utf8'));
  const plugin = siteOriginPlugin({ log: quiet });
  plugin.configResolved({ root: dir, build: { outDir: '.' }, env: value === undefined ? {} : { VITE_SITE_ORIGIN: value } });
  const read = () => Object.fromEntries(SEO_FILES.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
  return { run: () => plugin.closeBundle(), read, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('siteOrigin accepts exact https origins only', () => {
  assert.equal(siteOrigin('https://www.example.com'), 'https://www.example.com');
  assert.equal(siteOrigin('https://d111111abcdef8.cloudfront.net'), 'https://d111111abcdef8.cloudfront.net');
  for (const bad of [undefined, '', 'www.example.com', 'http://www.example.com', 'https://www.example.com/',
    'https://www.example.com/path', 'https://user:pw@www.example.com', 'javascript:alert(1)', 'https://WWW.example.com']) {
    assert.equal(siteOrigin(bad), null, String(bad));
  }
});

test('unset: robots.txt and sitemap.xml are byte-identical (Netlify build unchanged)', () => {
  const b = build(undefined);
  try {
    const before = b.read();
    b.run();
    assert.deepEqual(b.read(), before);
  } finally { b.done(); }
});

test('set: every URL moves to the new origin and nothing else changes', () => {
  const b = build('https://www.example.com');
  try {
    const before = b.read();
    b.run();
    const after = b.read();
    for (const f of SEO_FILES) {
      assert.ok(!after[f].includes(SITE_ORIGIN), `${f} still names ${SITE_ORIGIN}`);
      assert.equal(after[f], retarget(before[f], SITE_ORIGIN, 'https://www.example.com'));
    }
    assert.match(after['robots.txt'], /^Sitemap: https:\/\/www\.example\.com\/sitemap\.xml$/m);
    const locs = [...after['sitemap.xml'].matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.ok(locs.length > 5 && locs.every((l) => l.startsWith('https://www.example.com/')));
  } finally { b.done(); }
});

test('set but invalid: the build fails and nothing is written', () => {
  for (const bad of ['http://www.example.com', 'https://www.example.com/', 'www.example.com']) {
    const b = build(bad);
    try {
      const before = b.read();
      assert.throws(() => b.run(), /exact https origin/);
      assert.deepEqual(b.read(), before);
    } finally { b.done(); }
  }
});

test('vite.config.js loads the plugin', () => {
  assert.match(readFileSync(join(root, 'vite.config.js'), 'utf8'), /siteOriginPlugin\(\)/);
});
