// Legal pages (/privacy, /grievance, /disclaimer, /terms): routes, footer links, SEO, and that the
// text shown is exactly the company's official published text (no edited or invented wording).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { LEGAL_PAGES, PRIVACY_POLICY, TERMS_AND_CONDITIONS, lastUpdated } from '../src/js/legal/index.js';
import { legalLinks, contact } from '../src/js/Footer.js';
import { PAGES } from '../src/config/seo.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const APP = read('src/App.jsx');
const ROUTES = new Map(
  [...APP.matchAll(/<Route path=['"]\/?([^'"]*)['"] element=\{<(\w+) \/>\}/g)].map((m) => [`/${m[1]}`, m[2]]),
);
const sha256 = (doc) => createHash('sha256').update(JSON.stringify(doc)).digest('hex');

/** All text of a block run list, as a reader sees it (line breaks as spaces). */
const plain = (v) =>
  (Array.isArray(v) ? v : [v]).map((s) => (typeof s === 'string' ? s : s.br ? ' ' : (s.strong ?? s.text))).join('');
const sectionText = (s) => [s.heading || '', ...s.blocks.flatMap((b) => (b.ul ? b.ul.map(plain) : [plain(b.p)]))].join('\n');

const PAGE_FILES = { '/privacy': 'Privacy', '/grievance': 'Grievance', '/disclaimer': 'Disclaimer', '/terms': 'Terms' };

test('each legal route renders its own page, which shows LEGAL_PAGES[route]', () => {
  for (const [route, component] of Object.entries(PAGE_FILES)) {
    assert.equal(ROUTES.get(route), component, `${route} → <${component} />`);
    const src = read(`src/pages/${component}.jsx`);
    assert.match(src, new RegExp(`<LegalDocument page=\\{LEGAL_PAGES\\['${route}'\\]\\} />`), component);
  }
  assert.deepEqual(Object.keys(LEGAL_PAGES).sort(), Object.keys(PAGE_FILES).sort());
});

test('footer Legal links: Privacy Policy, Grievance Redressal, Disclaimer, Terms of Use, each to its page', () => {
  assert.deepEqual(
    legalLinks.map((l) => [l.label, l.href]),
    [
      ['Privacy Policy', '/privacy'],
      ['Grievance Redressal', '/grievance'],
      ['Disclaimer', '/disclaimer'],
      ['Terms of Use', '/terms'],
    ],
  );
  for (const { href } of legalLinks) assert.ok(PAGE_FILES[href] && ROUTES.has(href), href);
});

test('SEO: every legal page has a title and a description', () => {
  for (const route of Object.keys(PAGE_FILES)) {
    assert.match(PAGES[route].title, new RegExp(`^${LEGAL_PAGES[route].title} \\| `), route);
    assert.ok(PAGES[route].description.length > 20, route);
  }
});

test('official text is unchanged: pinned to the copy of the published pages (sha256)', () => {
  // If this fails, the legal text was edited. It must only change by re-copying the official page
  // (see the header of src/js/legal/privacyPolicy.js), after which the hash is updated here.
  assert.equal(sha256(PRIVACY_POLICY), 'c7aa75eac4aa90cdcb078217e836538e61852f1cf7c9c07b0d4fa388d55f649f');
  assert.equal(sha256(TERMS_AND_CONDITIONS), 'eb7bdc8825e1048d557a8a103ebb07214fe2b8a28f3ae080f68e0dd66db1c3d4');
  assert.equal(PRIVACY_POLICY.source.url, 'https://www.firstadvisorsinsurance.com/privacy');
  assert.equal(TERMS_AND_CONDITIONS.source.url, 'https://www.firstadvisorsinsurance.com/tcn');
  assert.equal(lastUpdated(PRIVACY_POLICY), 'Last Updated: 03 September 2026');
  assert.equal(lastUpdated(TERMS_AND_CONDITIONS), 'Last Updated: 03 September 2026');
});

test('documents are complete: an introduction and every numbered section, in order', () => {
  const numbers = (doc) => doc.sections.slice(1).map((s) => Number(s.heading.split('.')[0]));
  assert.equal(PRIVACY_POLICY.sections[0].heading, null);
  assert.deepEqual(numbers(PRIVACY_POLICY), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(TERMS_AND_CONDITIONS.sections[0].heading, null);
  assert.deepEqual(numbers(TERMS_AND_CONDITIONS), Array.from({ length: 16 }, (_, i) => i + 1));
});

test('pages show only sections of the official documents (no text written for this site)', () => {
  for (const [route, page] of Object.entries(LEGAL_PAGES)) {
    for (const { doc, sections } of page.parts) {
      assert.ok([PRIVACY_POLICY, TERMS_AND_CONDITIONS].includes(doc), route);
      for (const s of sections) assert.ok(doc.sections.includes(s), `${route}: "${s.heading}" is a section of ${doc.title}`);
    }
  }
  const headings = (route) => LEGAL_PAGES[route].parts.flatMap((p) => p.sections.map((s) => `${p.doc.title}: ${s.heading}`));
  assert.equal(LEGAL_PAGES['/privacy'].parts[0].sections, PRIVACY_POLICY.sections);
  assert.equal(LEGAL_PAGES['/terms'].parts[0].sections, TERMS_AND_CONDITIONS.sections);
  assert.deepEqual(headings('/grievance'), [
    'Privacy Policy: 10. Grievance Officer / Contact Us',
    'Terms and Conditions: 12. Grievance Redressal',
  ]);
  assert.deepEqual(headings('/disclaimer'), ['Privacy Policy: 11. Regulatory Disclaimer']);
});

test('grievance page carries the official contact details; disclaimer page the IRDAI licence', () => {
  const grievance = LEGAL_PAGES['/grievance'].parts.flatMap((p) => p.sections).map(sectionText).join('\n');
  for (const s of ['support@firstadvisorsinsurance.com', '1800-890-9195', '+91-22-48012854', '+91-120-4577666', 'Office No. 410, A Wing']) {
    assert.ok(grievance.includes(s), s);
  }
  // The site footer shows the same e-mail address and toll-free number as the official text.
  assert.ok(grievance.includes(contact.email) && grievance.includes(contact.phone));
  const disclaimer = sectionText(LEGAL_PAGES['/disclaimer'].parts[0].sections[0]);
  assert.match(disclaimer, /IRDAI License No\. 584, valid till 07-02-2029/);
});

test('links inside the legal text are only mailto: and tel: links', () => {
  const links = [PRIVACY_POLICY, TERMS_AND_CONDITIONS].flatMap((d) =>
    d.sections.flatMap((s) => s.blocks.flatMap((b) => (b.ul ? b.ul : [b.p]).flat())).filter((x) => x && x.href),
  );
  assert.ok(links.length > 0);
  for (const { href, text } of links) {
    assert.match(href, /^(mailto|tel):/);
    assert.equal(href.replace(/^mailto:|^tel:|\+91|[-\s]/g, ''), text.replace(/\+91|[-\s]/g, ''), href);
  }
  assert.match(read('src/components/common/LegalDocument.jsx'), /if \(\/\^\(mailto\|tel\):\/\.test\(seg\.href\)\)/);
});
