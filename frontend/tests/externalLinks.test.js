// External links (to another website) open in a new tab with rel="noopener noreferrer",
// everywhere: the home "Our Services" cards, the hero "Explore Now" button and the footer icons.
// Destinations are not checked or changed here (they are company information).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const NEW_TAB = /\{ target: '_blank', rel: 'noopener noreferrer' \}/;
const isExternal = (href) => /^https?:\/\//i.test(href);
// Services.js imports images, so read its hrefs from the source text.
const services = [...read('js/Services.js').matchAll(/href:\s*['"]([^'"]+)['"]/g)].map((m) => ({ href: m[1] }));

test('Our Services: a card linking to another website opens in a new tab (noopener)', () => {
  const src = read('components/OurServices.jsx');
  assert.match(src, /\{\.\.\.\(\/\^https\?:\\\/\\\/\/i\.test\(s\.href\) \? \{ target: '_blank', rel: 'noopener noreferrer' \} : \{\}\)\}/);
  // The rule matters today: at least one card points outside this site; internal ones stay in the tab.
  assert.ok(services.some((s) => isExternal(s.href)), 'an external service card exists');
  assert.ok(services.some((s) => !isExternal(s.href)), 'internal service cards exist');
});

test('the other external links keep opening in a new tab (noopener)', () => {
  assert.match(read('components/common/HeroCta.jsx'), NEW_TAB);
  const footer = read('components/common/Footer.jsx');
  assert.match(footer, /target="_blank"\s+rel="noopener noreferrer"/);
});
