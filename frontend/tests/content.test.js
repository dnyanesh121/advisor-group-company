import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

// The data modules import images, which Node cannot load: replace those imports with stubs.
async function loadDataModule(rel) {
  const code = readFileSync(join(SRC, rel), 'utf8').replace(
    /^import (\w+) from '[^']+\.(png|jpe?g|webp|svg)';$/gm,
    "const $1 = '$1';",
  );
  return import(`data:text/javascript,${encodeURIComponent(code)}`);
}

function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test('homepage Blogs/Media: the three exact approved titles and descriptions, in order', async () => {
  const { default: blogs } = await loadDataModule('js/Blogs.js');
  assert.deepEqual(
    blogs.map(({ title, desc, image }) => ({ title, desc, image })),
    [
      {
        title: 'Grow Your Wealth with Investment Insurance',
        desc: 'Grow your wealth while protecting your family. Investment-linked insurance plans combine life cover with market-linked returns, helping your savings rise. Let First Advisors guide you toward smarter, secure financial growth.',
        image: 'blog1',
      },
      {
        title: 'Protect What Matters Most',
        desc: "Your family's happiness deserves protection. A family floater health plan covers everyone under one policy, keeping medical worries away. Let First Advisors help you choose the right family cover today.",
        image: 'blog2',
      },
      {
        title: 'Secure Your Business Growth',
        desc: 'Running a business means facing risks every day. Business insurance safeguards your assets, employees and operations against unexpected losses. Partner with First Advisors to keep your company growing with confidence.',
        image: 'blog3',
      },
    ],
  );
});

test('homepage blog cards open their full article on the Blogs & Media page', async () => {
  const { default: blogs } = await loadDataModule('js/Blogs.js');
  const { default: articles } = await loadDataModule('js/Articles.js');
  const slugs = articles.map((a) => a.slug);
  assert.equal(new Set(slugs).size, articles.length, 'every article has a unique slug');
  for (const slug of slugs) assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, slug);
  assert.deepEqual(
    blogs.map((b) => b.href),
    ['/blog-media#smart-investment-strategies', '/blog-media#health-insurance-guide', '/blog-media#business-insurance-guide'],
  );
  for (const { href } of blogs) {
    const [path, slug] = href.split('#');
    assert.equal(path, '/blog-media');
    assert.ok(slugs.includes(slug), `no article for ${href}`);
  }
  // The card is the anchor target, and the page opens it from the URL hash.
  const page = readFileSync(join(SRC, 'components/BlogsMedia/Latestarticles.jsx'), 'utf8');
  assert.match(page, /<article key=\{t\} id=\{slug\}/);
  assert.match(page, /useLocation\(\)/);
  assert.match(page, /details\.open = true/);
  const home = readFileSync(join(SRC, 'components/BlogsMedia.jsx'), 'utf8');
  assert.match(home, /<Link key=\{b\.id\} to=\{b\.href\}/);
});

test('Blogs & Media articles: the six original titles plus the business insurance article, each a complete article with an introduction and a conclusion', async () => {
  const { default: articles, ARTICLE_DISCLAIMER } = await loadDataModule('js/Articles.js');
  assert.deepEqual(
    articles.map((a) => a.title),
    [
      'A Complete Guide to Choosing the Right Health Insurance',
      'Smart Investment Strategies for a Better Financial Future',
      'Everything You Need to Know Before Buying Your Dream Home',
      'Car Insurance Explained: Coverage, Benefits & Tips',
      'Home Loans Made Simple: A Guide for First-Time Buyers',
      'Building Wealth Through Smart Financial Planning',
      'Business Insurance: Protecting Your Company, People and Growth',
    ],
  );
  for (const a of articles) {
    assert.ok(a.excerpt.length > 80, `${a.title}: excerpt`);
    assert.ok(a.image && a.author && a.date, `${a.title}: card fields`);
    const [intro, ...rest] = a.sections;
    assert.ok(!intro.heading && intro.paragraphs?.length, `${a.title}: introduction first`);
    assert.ok(rest.length >= 3, `${a.title}: body sections`);
    assert.ok(rest.some((s) => s.list?.length), `${a.title}: practical points`);
    assert.equal(rest.at(-1).heading, 'Conclusion', `${a.title}: conclusion last`);
  }
  assert.match(ARTICLE_DISCLAIMER, /subject to market risks/);
});

test('article wording makes no promises of guaranteed returns or claim approval', async () => {
  const { default: articles } = await loadDataModule('js/Articles.js');
  // Every text string of the articles, except cautionary tips ("Avoid offers that promise ...").
  const strings = [];
  const walk = (v) => (typeof v === 'string' ? strings.push(v) : v && typeof v === 'object' && Object.values(v).forEach(walk));
  walk(articles);
  const text = strings.filter((x) => !/^avoid\b/i.test(x)).join('\n').toLowerCase();
  for (const phrase of ['guaranteed return', 'assured return', 'risk-free', 'risk free', 'guaranteed claim', '100%', 'best returns', 'high returns']) {
    assert.ok(!text.includes(phrase), phrase);
  }
});

test('no Lorem Ipsum or dummy "#" links anywhere in the frontend source', () => {
  for (const f of files(SRC).filter((x) => ['.js', '.jsx', '.css', '.html'].includes(extname(x)))) {
    const code = readFileSync(f, 'utf8');
    assert.doesNotMatch(code, /lorem|ipsum|consectetuer|dummy or placeholder text/i, f);
    // Commented-out entries (e.g. footer links not yet published) are allowed.
    const live = code.split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
    assert.doesNotMatch(live, /href(:|=)\s*\{?\s*['"]#['"]/, f);
  }
});

function allStrings(value) {
  const out = [];
  const walk = (v) => (typeof v === 'string' ? out.push(v) : v && typeof v === 'object' && Object.values(v).forEach(walk));
  walk(value);
  return out;
}

const PROMISES = ['guaranteed return', 'assured return', 'risk-free', 'risk free', 'guaranteed claim', 'guaranteed approval', 'instant approval', '100%', 'best returns', 'high returns', 'lowest interest', 'lowest rate'];

test('FAQ: every question on every page has a real, cautious answer', async () => {
  const code = readFileSync(join(SRC, 'js/Faqdata.js'), 'utf8').replace(/^import .+;$/gm, '').replace(/amfiDistributorStatement\(\)/g, "''");
  const faq = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  const lists = ['mutualFundFaqs', 'insuranceFaqs', 'loansFaqs', 'realestateFaqs', 'webDigitalFaqs'];
  for (const name of lists) {
    assert.ok(faq[name].length >= 6, name);
    for (const { q, a } of faq[name]) {
      assert.match(q, /^[A-Z].*\?$/, `${name}: question "${q}"`);
      assert.doesNotMatch(q, /\s{2}/, `${name}: question "${q}"`);
      assert.ok(typeof a === 'string' && a.length >= 150, `${name}: answer to "${q}"`);
      // No specific rates, fees, percentages or durations promised in an answer.
      assert.doesNotMatch(a, /\d+(\.\d+)?\s*%|₹|rs\.?\s*\d|\d+\s*(days?|hours?|weeks?)\b/i, `${name}: "${q}"`);
    }
    const text = allStrings(faq[name]).join('\n').toLowerCase();
    for (const phrase of PROMISES) assert.ok(!text.includes(phrase), `${name}: ${phrase}`);
  }
  // Loan and real-estate disclaimers end cleanly (no stray "..").
  assert.doesNotMatch(faq.DISCLAIMER_LOANS, /\.\.$/);
});

test('Loans products: the four loan types keep their titles and have real descriptions', () => {
  const code = readFileSync(join(SRC, 'components/Loans/LoanProducts.jsx'), 'utf8');
  const titles = [...code.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(titles, ['Home Loan', 'Personal Loan', 'Business Loan', 'Loan Against Property']);
  const descs = [...code.matchAll(/desc:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.equal(descs.length, 4);
  for (const d of descs) {
    assert.ok(d.length >= 150, d);
    assert.doesNotMatch(d, /\d/, `no rates, fees or timelines: ${d}`);
    for (const phrase of PROMISES) assert.ok(!d.toLowerCase().includes(phrase), phrase);
  }
  // No links to loan pages that do not exist.
  assert.doesNotMatch(code, /(applyHref|moreHref):/);
});

test('Our Presence: description uses only verified cities and offices, no invented contact details', async () => {
  const { description } = await import(new URL('../src/js/Presence.js', import.meta.url));
  const mapCities = ['Mumbai', 'New Delhi', 'Noida', 'Jaipur', 'Patna', 'Ranchi', 'Dhanbad', 'Kolkata'];
  for (const city of mapCities) assert.ok(description.includes(city), city);
  // Office localities come from the addresses in ContactUs/Offices.jsx.
  const offices = readFileSync(join(SRC, 'components/ContactUs/Offices.jsx'), 'utf8');
  for (const place of ['Malad East', 'Dhanbad', 'Netaji Subhash Place', 'Pitampura']) {
    assert.ok(description.includes(place) && offices.includes(place), place);
  }
  assert.doesNotMatch(description, /\d|@|www\.|https?:/, 'no phone numbers, emails or URLs in the text');
  const presence = readFileSync(join(SRC, 'components/OurPresence.jsx'), 'utf8');
  assert.match(presence, /alt="Map of India showing our offices in Mumbai, New Delhi, Noida, Jaipur, Patna, Ranchi, Dhanbad and Kolkata"/);
});

test('Career: the five demo listings (both Accounts Manager entries included) are unchanged', () => {
  const code = readFileSync(join(SRC, 'components/Career/Openposition.jsx'), 'utf8');
  const literal = code.slice(code.indexOf('const JOBS = ['), code.indexOf('];', code.indexOf('const JOBS = [')) + 2);
  const jobs = new Function(`${literal}\nreturn JOBS;`)();
  assert.deepEqual(jobs, [
    { id: 'accounts-manager', title: 'Accounts Manager – Insurance Broking', type: 'Full Time', department: 'Accounts & Finance', location: 'Goregaon East, Mumbai', experience: '10+ Years', skills: ['Tally', 'GST/TDS', 'Financial MIS'] },
    { id: 'sales-executive', title: 'Sales Executive', type: 'Full Time', department: 'Sales', location: 'Goregaon East, Mumbai', experience: '0–3 Years', skills: ['Retail Sales', 'Insurance'] },
    { id: 'ops-manager', title: 'Insurance Operations Manager', type: 'Full Time', department: 'Insurance Operations', location: 'Mumbai-Goregaon East', experience: '5+ Years', skills: ['Tally', 'GST/TDS', 'Financial MIS'] },
    { id: 'telecaller', title: 'Telecaller / Back Office Executive', type: 'Full Time', department: 'Insurance Operations', location: 'Malad East, Mumbai', experience: '0–3 Years', skills: ['Telecalling', 'Customer Handling', 'Lead Follow-up', 'CRM', 'MS Excel', 'Documentation'] },
    { id: 'acc-manager', title: 'Accounts Manager – Insurance Broking', type: 'Full Time', department: 'Accounts & Finance', location: 'Goregaon East, Mumbai', experience: '0–3 Years', skills: ['IRDAI Compliance · Policy Management · SOPs · Customer Support · MS Excel'] },
  ]);
});

test('career page: no Apply Now link to a page that does not exist', () => {
  const routes = [...readFileSync(join(SRC, 'App.jsx'), 'utf8').matchAll(/<Route path=['"]\/?([^'"]*)['"]/g)].map((m) => `/${m[1]}`);
  const career = readFileSync(join(SRC, 'components/Career/Openposition.jsx'), 'utf8');
  for (const [, href] of career.matchAll(/applyHref:\s*['"]([^'"]+)['"]/g)) {
    const internal = href.startsWith('/');
    assert.ok(!internal || routes.includes(href.split(/[?#]/)[0]), `invalid apply link ${href}`);
  }
  // A button without a destination or handler would do nothing: it must not be rendered.
  assert.doesNotMatch(career, /onClick=\{\(\) => onApply\?\.\(job\)\}/);
  const all = files(SRC).filter((f) => ['.js', '.jsx'].includes(extname(f)));
  for (const f of all) assert.doesNotMatch(readFileSync(f, 'utf8'), /\/careers\/apply/, f);
});
