// Harmless XSS probes for the browser tests. Every payload, if it ever ran, would only call
// window.__xssHit(id), a canary installed before the page's own scripts. Nothing is sent
// anywhere: the API is mocked and the network guard (fixtures.js) stays on.
import { expect } from '@playwright/test';

/** [id, payload]: HTML, script, URL, template and parser-confusion shapes. */
export const PAYLOADS = Object.freeze([
  ['img-onerror', `<img src=x onerror="__xssHit('img-onerror')">`],
  ['script-tag', `<script>__xssHit('script-tag')</script>`],
  ['svg-onload', `"><svg onload="__xssHit('svg-onload')">`],
  ['iframe-srcdoc', `'><iframe srcdoc="<script>parent.__xssHit('iframe-srcdoc')</script>">`],
  ['js-url', `javascript:__xssHit('js-url')`],
  ['anchor-js-url', `<a href="javascript:__xssHit('anchor-js-url')">open</a>`],
  ['details-ontoggle', `<details open ontoggle="__xssHit('details-ontoggle')">x</details>`],
  ['mxss-math', `<math><mtext><table><mglyph><style><img src=x onerror="__xssHit('mxss-math')">`],
  ['template-braces', `{{constructor.constructor('__xssHit("template-braces")')()}}`],
  ['template-literal', '${__xssHit("template-literal")}'],
  ['style-tag', '<style>body{display:none}</style>'],
  ['html-entities', '&lt;b&gt;entities stay literal&lt;/b&gt; &amp;amp;'],
  ['bidi-override', 'E2E \u202Ereversed text\u202C visitor'],
]);

// Elements that never belong inside an enquiry form.
const DANGEROUS = 'script, img, svg, iframe, object, embed, style, link, base, meta, a, details, math, template';

/**
 * Installs the canaries before any page script runs: __xssHit(), alert/confirm/prompt, and a
 * recorder of Content-Security-Policy violations. Call before page.goto().
 */
export async function installCanaries(page) {
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(`${dialog.type()}: ${dialog.message()}`);
    dialog.dismiss().catch(() => {});
  });
  await page.addInitScript(() => {
    const record = { hits: [], dialogs: [], csp: [] };
    Object.defineProperty(window, '__xss', { value: record });
    Object.defineProperty(window, '__xssHit', { value: (id) => record.hits.push(String(id)) });
    for (const name of ['alert', 'confirm', 'prompt', 'print']) {
      Object.defineProperty(window, name, { value: (...args) => record.dialogs.push(`${name}(${args.join(',')})`) });
    }
    document.addEventListener(
      'securitypolicyviolation',
      (e) => record.csp.push({ directive: e.effectiveDirective || e.violatedDirective, blocked: e.blockedURI, sample: e.sample }),
      true,
    );
  });
  return { dialogs };
}

/** What the canaries recorded in the page. */
export function canaryRecord(page) {
  return page.evaluate(() => ({ hits: [...window.__xss.hits], dialogs: [...window.__xss.dialogs], csp: [...window.__xss.csp] }));
}

/** A count of everything that would show injected markup or script, page-wide and in the form. */
export function domSnapshot(page, form) {
  return form.evaluate((formEl, dangerous) => {
    const all = [...document.querySelectorAll('*')];
    return {
      scripts: document.scripts.length,
      iframes: document.querySelectorAll('iframe').length,
      objects: document.querySelectorAll('object, embed').length,
      styles: document.querySelectorAll('style, link[rel="stylesheet"]').length,
      bases: document.querySelectorAll('base').length,
      inlineHandlers: all.flatMap((el) => [...el.attributes].filter((a) => /^on/i.test(a.name)).map((a) => `${el.tagName}[${a.name}]`)),
      scriptUrls: all.flatMap((el) =>
        [...el.attributes].filter((a) => /^\s*javascript:/i.test(a.value) && a.name !== 'value').map((a) => `${el.tagName}[${a.name}]`),
      ),
      formDangerous: [...formEl.querySelectorAll(dangerous)].map((el) => el.tagName),
      bodyVisible: getComputedStyle(document.body).display !== 'none',
      title: document.title,
    };
  }, DANGEROUS);
}

/**
 * Nothing ran and nothing was injected: no canary call, no dialog, no CSP violation, and the
 * page's structure is the same as before the payloads were used.
 */
export async function expectNoExecution(page, form, before, { dialogs }) {
  const record = await canaryRecord(page);
  expect(record.hits, 'payload code ran').toStrictEqual([]);
  expect(record.dialogs, 'dialog functions called').toStrictEqual([]);
  expect(dialogs, 'browser dialogs opened').toStrictEqual([]);
  expect(record.csp, 'CSP violations (the policy had to block something)').toStrictEqual([]);
  const after = await domSnapshot(page, form);
  expect(after).toStrictEqual(before);
  expect(after.inlineHandlers).toStrictEqual([]);
  expect(after.scriptUrls).toStrictEqual([]);
  expect(after.formDangerous).toStrictEqual([]);
}

/** The element shows exactly `text` as plain text: no child elements at all. */
export async function expectPlainText(locator, text) {
  await expect(locator).toHaveText(text, { useInnerText: false });
  expect(await locator.evaluate((el) => el.textContent)).toBe(text);
  expect(await locator.evaluate((el) => el.childElementCount), 'child elements').toBe(0);
}
