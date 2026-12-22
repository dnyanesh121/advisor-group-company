// Footer "Quick Links": the About Us link points at the existing About page route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quickLinks, legalLinks } from '../src/js/Footer.js';

const APP = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
/** Route path (leading slash added) → element name, from App.jsx. */
const ROUTES = new Map(
  [...APP.matchAll(/<Route path=['"]\/?([^'"]*)['"] element=\{<(\w+) \/>\}/g)].map((m) => [`/${m[1]}`, m[2]]),
);

test('Quick Links contains About Us, right after Home, linking to /about', () => {
  assert.deepEqual(
    quickLinks.map((l) => [l.label, l.href]),
    [
      ['Home', '/'],
      ['About Us', '/about'],
      ['Events', '/event-news'],
      ['Careers', '/career'],
      ['Contact Us', '/contact-us'],
    ],
  );
});

test('the About Us link resolves to the existing About page, not the 404 page', () => {
  const about = quickLinks.find((l) => l.label === 'About Us');
  assert.equal(ROUTES.get(about.href), 'About');
  assert.equal(ROUTES.has('/about-us'), false, '/about-us is not a route: it would show the 404 page');
});

test('every Quick Link resolves to a defined page route', () => {
  for (const { label, href } of quickLinks) {
    assert.ok(ROUTES.has(href) && ROUTES.get(href) !== 'NotFound', `${label} → ${href}`);
  }
});

test('the four legal links point at their legal pages (details in tests/legal.test.js)', () => {
  assert.deepEqual(
    legalLinks.map((l) => [l.label, ROUTES.get(l.href)]),
    [
      ['Privacy Policy', 'Privacy'],
      ['Grievance Redressal', 'Grievance'],
      ['Disclaimer', 'Disclaimer'],
      ['Terms of Use', 'Terms'],
    ],
  );
});
