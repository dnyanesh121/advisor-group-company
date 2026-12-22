// SEO and site-shell checks: page metadata, sitemap, robots.txt, favicon, 404 route. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGES, NOT_FOUND, SITE_ORIGIN, pageMeta } from '../src/config/seo.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// Paths of the page routes in App.jsx (leading slash added where the route omits it).
function appRoutes() {
  return [...read('src/App.jsx').matchAll(/<Route path=['"]([^'"]+)['"]/g)]
    .map((m) => m[1])
    .filter((p) => p !== '*')
    .map((p) => (p.startsWith('/') ? p : `/${p}`));
}

test('every route has a title and description, and nothing else is listed', () => {
  assert.deepEqual(Object.keys(PAGES).sort(), appRoutes().sort());
  for (const [path, { title, description }] of Object.entries(PAGES)) {
    assert.ok(title.length >= 10 && title.length <= 90, `${path}: title length ${title.length}`);
    assert.ok(description.length >= 50 && description.length <= 300, `${path}: description length ${description.length}`);
    assert.doesNotMatch(title, /[,|]\s*$/, `${path}: title ends with a separator`);
  }
  assert.equal(new Set(Object.values(PAGES).map((p) => p.title)).size, Object.keys(PAGES).length, 'titles are unique');
});

test('pageMeta: known paths, trailing slash, unknown paths', () => {
  assert.equal(pageMeta('/loans'), PAGES['/loans']);
  assert.equal(pageMeta('/loans/'), PAGES['/loans']);
  assert.equal(pageMeta('/'), PAGES['/']);
  assert.equal(pageMeta('/insurance/travel'), NOT_FOUND);
});

test('App.jsx: catch-all route renders the 404 page; RouteMeta is mounted', () => {
  const app = read('src/App.jsx');
  assert.match(app, /<Route path=['"]\*['"] element=\{<NotFound \/>\} \/>/);
  assert.match(app, /<RouteMeta \/>/);
});

test('public/sitemap.xml lists exactly the routes, on the site origin', () => {
  const xml = read('public/sitemap.xml');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs.sort(), appRoutes().map((p) => SITE_ORIGIN + p).sort());
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
});

test('public/robots.txt allows crawling and points at the sitemap', () => {
  const robots = read('public/robots.txt');
  assert.match(robots, /^User-agent: \*$/m);
  assert.doesNotMatch(robots, /^Disallow: \/\s*$/m);
  assert.match(robots, new RegExp(`^Sitemap: ${SITE_ORIGIN}/sitemap.xml$`, 'm'));
});

test('index.html: favicon file exists, default title and description present', () => {
  const html = read('index.html');
  const icon = html.match(/<link rel="icon" type="image\/png" href="\/([^"]+)"/);
  assert.ok(icon, 'favicon link');
  assert.ok(existsSync(join(ROOT, icon[1])), `favicon ${icon[1]} exists`);
  assert.match(html, /<title>[^<]*[^,|\s]<\/title>/);
  assert.match(html, /<meta name="description" content="[^"]{50,}" \/>/);
});

test('no Vite template leftovers in public/; no oversized images', () => {
  for (const f of ['favicon.svg', 'icons.svg']) assert.ok(!existsSync(join(ROOT, 'public', f)), `public/${f} removed`);
  // The About page hero was a 16 MB, 7500 px photo; keep it resized.
  const about = statSync(join(ROOT, 'src/assets/AboutUs/about-us.jpg')).size;
  assert.ok(about < 1_000_000, `about-us.jpg is ${about} bytes`);
});

test('every PageHero without visible text has a page title (no empty <h1>)', () => {
  const pages = ['About', 'BlogMedia', 'Careeer', 'ContactUs', 'EventNews'];
  for (const p of pages) {
    const src = read(`src/pages/${p}.jsx`);
    const hero = src.match(/<PageHero[\s\S]*?\/>/);
    assert.ok(hero, `${p}: PageHero`);
    if (!/\b(label|text)=/.test(hero[0])) assert.match(hero[0], /\btitle="[^"]+"/, `${p}: title`);
  }
  assert.match(read('src/components/common/PageHero.jsx'), /<h1 className="sr-only">\{title\}<\/h1>/);
  assert.match(read('src/index.css'), /\.sr-only \{/);
});
