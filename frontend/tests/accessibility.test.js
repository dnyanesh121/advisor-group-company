// Regression tests for the accessibility findings B5, B7, B8 and B9 of the full testing report.
// They read the source (no browser): the browser checks with axe-core run separately.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const jsxNoComments = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

// ---------- WCAG 2.x contrast ----------
function luminance(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const ROOT_CSS = noComments(read('index.css'));
const rootVar = (name) => {
  const m = ROOT_CSS.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{3,6})`));
  assert.ok(m, `${name} defined in :root`);
  return m[1];
};

/** Resolves a declaration value: a hex colour, or var(--x, #fallback) → the :root value of --x. */
function resolveColour(value) {
  const v = value.trim();
  if (v.startsWith('#')) return v;
  const m = v.match(/^var\((--[\w-]+)(?:,\s*(#[0-9a-fA-F]{3,6}))?\)$/);
  assert.ok(m, `unsupported colour value: ${v}`);
  const fromRoot = rootVar(m[1]);
  if (m[2]) assert.equal(m[2].toLowerCase(), fromRoot.toLowerCase(), `fallback for ${m[1]} matches :root`);
  return fromRoot;
}

/** The value of `prop` in the first rule whose selector list is exactly `selector`. */
function decl(cssFile, selector, prop) {
  const css = noComments(read(cssFile));
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = css.match(new RegExp(`(^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, 'm'));
  assert.ok(rule, `${selector} in ${cssFile}`);
  const d = rule[2].match(new RegExp(`(?:^|;|\\s)${prop}:\\s*([^;]+);`));
  assert.ok(d, `${prop} in ${selector}`);
  return d[1];
}

test('B5: the brand red for text and white-on-red buttons meets WCAG AA (4.5:1)', () => {
  const aa = rootVar('--brand-red-aa');
  assert.ok(contrast(aa, '#ffffff') >= 4.5, `white on ${aa}: ${contrast(aa, '#ffffff').toFixed(2)}`);
  assert.ok(contrast(aa, '#f6f7f9') >= 4.5, `${aa} on #f6f7f9: ${contrast(aa, '#f6f7f9').toFixed(2)}`);
  // The reason for the separate variable: the logo red itself is below 4.5:1 with white.
  assert.ok(contrast(rootVar('--brand-red'), '#ffffff') < 4.5);
});

test('B5: every element axe reported now uses colours at 4.5:1 or more', () => {
  const buttons = [
    ['css/CommonCss/HeroCta.css', '.hero__btn'], // / and /insurance (also the 404 page button)
    ['css/Contact.css', '.contact__btn'], // /mutual-funds, /loans, /real-estate, /web-digital
    ['css/ContactUs/Getintouch.css', '.gt__btn'], // /contact-us
  ];
  for (const [file, selector] of buttons) {
    const fg = resolveColour(decl(file, selector, 'color'));
    const bg = resolveColour(decl(file, selector, 'background'));
    const ratio = contrast(fg, bg);
    assert.ok(ratio >= 4.5, `${selector}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1`);
  }
  // /real-estate: the highlighted words of the title, on the section background.
  const sectionBg = resolveColour(decl('css/RealEstate/TrustedPartner.css', '.tp', 'background'));
  const span = resolveColour(decl('css/RealEstate/TrustedPartner.css', '.tp__title span', 'color'));
  const ratio = contrast(span, sectionBg);
  assert.ok(ratio >= 4.5, `.tp__title span: ${span} on ${sectionBg} is ${ratio.toFixed(2)}:1`);
});

const PAGES = readdirSync(new URL('../src/pages/', import.meta.url)).filter((f) => f.endsWith('.jsx'));

test('B7: the home page has exactly one <h1>; hero slides use <h2>', () => {
  const hero = jsxNoComments(read('components/common/HeroSection.jsx'));
  assert.equal((hero.match(/<h1\b/g) || []).length, 0, 'no <h1> inside the repeated slides');
  assert.match(hero, /<h2 className="hero__title">/);
  const home = jsxNoComments(read('pages/Home.jsx'));
  assert.equal((home.match(/<h1\b/g) || []).length, 1, 'one page heading in Home.jsx');
  assert.match(home, /<h1 className="sr-only">\{SITE_NAME\}<\/h1>/);
  // The slide title keeps its look: the hero styles apply to the new class too.
  assert.match(noComments(read('css/CommonCss/HeroSlider.css')), /\.hero__content \.hero__title\s*\{/);
  assert.match(noComments(read('css/CommonCss/HeroCta.css')), /\.hero \.hero__content \.hero__title\s*\{/);
});

test('B8: a skip link is the first focusable element and targets the main landmark', () => {
  const app = jsxNoComments(read('App.jsx'));
  assert.ok(app.indexOf('<SkipLink />') > -1 && app.indexOf('<SkipLink />') < app.indexOf('<Routes>'), 'SkipLink before the routes');
  const skip = read('components/common/SkipLink.jsx');
  assert.match(skip, /href=\{`#\$\{MAIN_CONTENT_ID\}`\}/);
  assert.match(skip, /Skip to main content/);
  const main = read('components/common/MainContent.jsx');
  assert.match(main, /export const MAIN_CONTENT_ID = 'main-content'/);
  assert.match(main, /<main id=\{MAIN_CONTENT_ID\} tabIndex=\{-1\}/);
  // Hidden until focused; visible on focus.
  const css = noComments(read('index.css'));
  assert.match(css, /\.skip-link\s*\{[^}]*transform:\s*translateY\(-200%\)/);
  assert.match(css, /\.skip-link:focus\s*\{[^}]*transform:\s*none/);
});

test('B8: every page has exactly one <main>, with the navbar before it and the footer after it', () => {
  assert.equal(PAGES.length, 12);
  for (const page of PAGES) {
    const src = jsxNoComments(read(`pages/${page}`));
    assert.equal((src.match(/<main\b/g) || []).length, 0, `${page}: no bare <main> (MainContent renders it)`);
    assert.equal((src.match(/<MainContent\b/g) || []).length, 1, `${page}: one MainContent`);
    const nav = src.indexOf('<Navbar />');
    const open = src.indexOf('<MainContent');
    const close = src.indexOf('</MainContent>');
    const footer = src.indexOf('<Footer />');
    assert.ok(nav > -1 && nav < open, `${page}: navbar (banner) outside and before main`);
    assert.ok(footer > close, `${page}: footer (contentinfo) outside and after main`);
  }
});

test('B9: the loans carousel track is a keyboard-focusable, labelled region with a focus style', () => {
  const src = read('components/Loans/LoanProducts.jsx');
  const track = src.match(/<div\s+className="loans__track"[^>]*>/);
  assert.ok(track, 'track element');
  assert.match(track[0], /tabIndex=\{0\}/);
  assert.match(track[0], /role="region"/);
  assert.match(track[0], /aria-label="Loan products"/);
  assert.match(noComments(read('css/Loans/LoanProducts.css')), /\.loans__track:focus-visible\s*\{[^}]*outline:\s*2px solid/);
});

test('B8: footer column titles do not skip heading levels (were <h4> after the page <h2>s)', () => {
  const footer = jsxNoComments(read('components/common/Footer.jsx'));
  assert.equal((footer.match(/<h[3-6]\b/g) || []).length, 0);
  assert.equal((footer.match(/<h2 className="footer__title">/g) || []).length, 2);
  // Same look as before: the rule moved to the class, with its explicit size.
  assert.match(noComments(read('css/CommonCss/Footer.css')), /\.footer__col \.footer__title\s*\{[^}]*font-size:\s*13\.5px/);
});
