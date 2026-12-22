// Insurance page product cards (src/components/Insurance/InsuranceProducts.jsx). Run with `npm test`.
// The six cards are information only: no product pages exist, so they must not look or act
// like links (no <a>, no hover lift, no pointer cursor, no focus ring).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const jsx = readFileSync(join(src, 'components', 'Insurance', 'InsuranceProducts.jsx'), 'utf8');
const css = readFileSync(join(src, 'css', 'Insurance', 'Insurance.css'), 'utf8');

test('the product cards are plain elements, not anchors, and name no product routes', () => {
  assert.ok(!/<a[\s>]/.test(jsx), 'InsuranceProducts.jsx must not render <a>');
  assert.match(jsx, /<div key=\{title\} className="ins-card">/);
  assert.ok(!/\/insurance\//.test(jsx), 'no links to product pages that do not exist');
  assert.ok(!/\b(href|onClick|tabIndex|role=)/.test(jsx), 'cards must not be made interactive');
});

test('the six cards keep their titles, order and icons', () => {
  const titles = [...jsx.matchAll(/\{ title: "([^"]+)", icon: (\w+) \}/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(titles, [
    ['Health', 'healthIcon'],
    ['Travel', 'travelIcon'],
    ['Home', 'homeIcon'],
    ['Mobility', 'mobilityIcon'],
    ['Term', 'termIcon'],
    ['Business', 'businessIcon'],
  ]);
});

test('the card styles have no interactive cues', () => {
  assert.ok(!/\.ins-card(?:__\w+)?:(hover|focus|focus-visible|active)\b/.test(css), 'no :hover/:focus/:active card styles');
  const card = /\.ins-card\s*\{([^}]*)\}/.exec(css);
  assert.ok(card, '.ins-card rule exists');
  assert.ok(!/cursor\s*:\s*pointer/.test(card[1]), 'no pointer cursor');
  assert.ok(!/transition|transform/.test(card[1]), 'no hover animation');
  // The look of the card itself is unchanged.
  assert.match(card[1], /box-shadow: 0 2px 8px rgba\(0, 0, 0, 0\.14\);/);
  assert.match(card[1], /border-radius: 10px;/);
  assert.match(card[1], /height: 96px;/);
});
