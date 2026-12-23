// Accessibility helpers: axe-core scans held to WCAG 2.0/2.1/2.2 A and AA plus axe's best
// practices, a strict check of the known issues (knownIssues.js), and colour contrast maths.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { KNOWN_ISSUES, STRICT } from './knownIssues.js';

export const WCAG_TAGS = Object.freeze(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']);

// Which known axe issue a violating element belongs to (entries with `axe` in the register),
// decided in the page.
const CLASSIFY = Object.fromEntries(
  Object.entries(KNOWN_ISSUES).filter(([, issue]) => issue.axe).map(([id, issue]) => [id, issue.axe]),
);

function record(issue) {
  const info = test.info();
  if (!info.annotations.some((a) => a.type === 'known-issue' && a.description.startsWith(issue))) {
    info.annotations.push({ type: 'known-issue', description: `${issue}: ${KNOWN_ISSUES[issue].summary}` });
  }
}

/**
 * A requirement that a listed known issue currently breaks. `met` is whether the requirement
 * holds. Not met: allowed only when `knownIssue` is given (and not in strict mode). Met while
 * a known issue is given: fails, so that the entry is removed once the site is fixed.
 */
export function expectRequirement(met, message, knownIssue) {
  if (!knownIssue || STRICT) {
    expect(met, message).toBe(true);
    return;
  }
  expect(met, `${message}: known issue ${knownIssue} no longer occurs here; update e2e/support/knownIssues.js`).toBe(false);
  record(knownIssue);
}

/**
 * Scans the whole page. Every violation must belong to a known issue listed in `expected`
 * ({ 'A11Y-1': nodeCount, ... }) with exactly that many elements; anything else fails.
 * The full results are attached to the test.
 */
export async function expectAxeClean(page, { label, expected = {} } = {}) {
  const results = await new AxeBuilder({ page }).withTags([...WCAG_TAGS, 'best-practice']).analyze();
  await test.info().attach(`axe ${label}`, {
    body: JSON.stringify({ url: results.url, violations: results.violations, incomplete: results.incomplete }, null, 2),
    contentType: 'application/json',
  });

  const found = {}; // issue → count
  const unexpected = [];
  for (const violation of results.violations) {
    for (const node of violation.nodes) {
      const target = node.target.join(' ');
      let issue = null;
      for (const [id, { rule, selector }] of Object.entries(CLASSIFY)) {
        if (rule !== violation.id) continue;
        const inside = await page.evaluate(([css, sel]) => document.querySelector(css)?.matches(sel) ?? false, [target, selector]);
        if (inside) issue = id;
      }
      if (issue && !STRICT) found[issue] = (found[issue] || 0) + 1;
      else unexpected.push(`${violation.id} [${violation.impact}] ${target}: ${(node.any[0] || node.all[0] || node.none[0] || {}).message || violation.help}`);
    }
  }
  expect(unexpected, `axe violations (${label})`).toStrictEqual([]);
  if (!STRICT) {
    expect(found, `known issues on this page (${label}): a change means an issue was fixed or spread; update e2e/support/knownIssues.js`).toStrictEqual(expected);
    for (const issue of Object.keys(found)) record(issue);
  }
  return results;
}

/** WCAG relative luminance contrast of two CSS rgb()/rgba() colours (alpha ignored). */
export function contrast(a, b) {
  const lum = (css) => {
    const [r, g, bl] = css.match(/[\d.]+/g).slice(0, 3).map(Number).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Computed style values once CSS transitions have settled (two equal reads 150 ms apart). */
export async function settledStyle(locator, props) {
  const read = () => locator.evaluate((el, names) => {
    const s = getComputedStyle(el);
    return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n)]));
  }, props);
  let previous = await read();
  for (let i = 0; i < 20; i += 1) {
    await locator.page().waitForTimeout(150);
    const current = await read();
    if (JSON.stringify(current) === JSON.stringify(previous)) return current;
    previous = current;
  }
  throw new Error('styles did not settle');
}
