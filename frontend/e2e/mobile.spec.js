// M1–M4: layout and use at phone size (375×812, touch) and desktop size (1280×800).
// Known site issues, if any, are listed in e2e/support/knownIssues.js: exactly, never ignored.
import { expect, test } from './support/fixtures.js';
import { expectRequirement } from './support/a11y.js';
import {
  BUSINESS_PAGES,
  FIX_FIELDS_MESSAGE,
  FORM_A,
  FORM_B,
  FORMS,
  MESSAGES,
  VISITOR,
  expectRequests,
  expectedBody,
  openForm,
} from './support/forms.js';

const PHONE = { name: 'phone 375×812', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true };
const DESKTOP = { name: 'desktop 1280×800', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false };
const PAGES = [...BUSINESS_PAGES.map((p) => [FORM_A, p.path, p.interest]), [FORM_B, FORM_B.path, '']];
const AA_TARGET = 24; // WCAG 2.2 2.5.8 Target Size (Minimum), AA
const TOUCH_TARGET = 44; // the approved plan's target for the button and one-line fields on a phone

/** Pixels the page is wider than the viewport (0 = no horizontal scrolling). */
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The element lies within the viewport horizontally and nothing in it is cut off sideways. */
async function expectFitsWidth(locator, width, label) {
  const box = await locator.boundingBox();
  expect(box, label).toBeTruthy();
  expect(box.x, `${label}: left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label}: right edge`).toBeLessThanOrEqual(width + 0.5);
  expect(await locator.evaluate((el) => el.scrollWidth - el.clientWidth), `${label}: content cut off`).toBeLessThanOrEqual(0);
}

for (const device of [PHONE, DESKTOP]) {
  const phone = device === PHONE;
  test.describe(device.name, () => {
    test.use({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });

    test.describe('M1 layout', () => {
      for (const [spec, path] of PAGES) {
        test(`${spec.id} on ${path}: no sideways scrolling, form fits, controls large enough`, async ({ page }) => {
          const f = await openForm(page, spec, path);
          expect(await overflow(page), 'page wider than the viewport').toBe(0);
          await expectFitsWidth(f.form, device.viewport.width, 'form');
          if (phone) {
            const box = await f.form.boundingBox();
            expect(box.width / device.viewport.width, 'form uses the phone width').toBeGreaterThanOrEqual(0.85);
          }
          for (const name of spec.order) {
            const box = await f.field(name).boundingBox();
            expect(box.height, `${name} height`).toBeGreaterThanOrEqual(AA_TARGET);
            expect(box.x + box.width, `${name} right edge`).toBeLessThanOrEqual(device.viewport.width);
          }

          await f.button.scrollIntoViewIfNeeded();
          await expect(f.button).toBeVisible();
          await expect(f.button).toBeInViewport();
          const button = await f.button.boundingBox();
          expect(button.height, 'button height (AA)').toBeGreaterThanOrEqual(AA_TARGET);
          expect(button.width, 'button width (AA)').toBeGreaterThanOrEqual(AA_TARGET);
          if (phone) {
            expectRequirement(button.height >= TOUCH_TARGET, `button is ${button.height}px tall, target ${TOUCH_TARGET}px`);
            for (const name of spec.order.filter((n) => n !== 'message')) {
              const box = await f.field(name).boundingBox();
              expectRequirement(box.height >= TOUCH_TARGET, `${name} is ${box.height}px tall, target ${TOUCH_TARGET}px`);
            }
          }
        });
      }
    });

    test.describe('M2 keyboards and autofill', () => {
      for (const spec of FORMS) {
        test(`${spec.id}: input types, input modes and autocomplete`, async ({ page }) => {
          const f = await openForm(page, spec);
          const expected = {
            name: { type: 'text', autocomplete: 'name', maxlength: '100' },
            mobile: { type: 'tel', inputmode: 'numeric', autocomplete: 'tel-national', maxlength: '10', pattern: '[0-9]{10}' },
            email: { type: 'email', inputmode: 'email', autocomplete: 'email', maxlength: '254' },
            subject: { type: 'text', maxlength: '150' },
            message: { maxlength: '2000' },
          };
          for (const [name, attrs] of Object.entries(expected)) {
            if (!(name in spec.labels)) continue;
            for (const [attr, value] of Object.entries(attrs)) await expect(f.field(name), `${name} ${attr}`).toHaveAttribute(attr, value);
          }
          await expect(f.field('message')).toHaveJSProperty('tagName', 'TEXTAREA');
          if (spec === FORM_A) await expect(f.field('interest')).toHaveJSProperty('tagName', 'SELECT');
          await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /width=device-width/);
        });
      }
    });

    test.describe('M3 messages wrap and stay visible', () => {
      for (const spec of FORMS) {
        test(`${spec.id}: after a refused submission the errors fit the screen and the first one is in view`, async ({ page }) => {
          const f = await openForm(page, spec);
          await f.submit();
          await expect(f.form.locator('[aria-invalid="true"]')).toHaveCount(spec.required.length);
          expect(await overflow(page)).toBe(0);
          for (const name of spec.required) {
            const id = await f.field(name).getAttribute('aria-describedby');
            await expectFitsWidth(f.form.locator(`[id="${id}"]`), device.viewport.width, `${name} error`);
          }
          const first = spec.order[0];
          await expect(f.field(first)).toBeFocused();
          await expect(f.field(first)).toBeInViewport();
          await expect(f.form.locator(`[id="${await f.field(first).getAttribute('aria-describedby')}"]`)).toBeInViewport();

          await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE);
          await expectFitsWidth(f.status, device.viewport.width, 'status line');
          const statusInView = await f.status.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= window.innerHeight;
          });
          expectRequirement(statusInView, 'status line in view after a refused submission');
        });

        test(`${spec.id}: the longest server message wraps inside the screen and is in view`, async ({ page, enquiryApi }) => {
          await enquiryApi({ status: 500 });
          const f = await openForm(page, spec);
          await f.fillValid();
          await f.submit();
          await expect(f.status).toHaveText(MESSAGES.server);
          expect(await overflow(page)).toBe(0);
          await expectFitsWidth(f.status, device.viewport.width, 'status line');
          await expect(f.status).toBeInViewport({ ratio: 1 });
          const lines = await f.status.evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; // rendered text lines
          });
          if (phone) expect(lines, 'wrapped onto several lines').toBeGreaterThan(1);
        });
      }
    });

    if (phone) {
      test.describe('M3 refused submission from different scroll positions and phone heights', () => {
        // Where the button is when it is tapped: centred, at the bottom edge, at the top (just
        // below the fixed menu). Each round starts from a fresh page.
        const POSITIONS = [['button centred', 'center'], ['button at the bottom edge', 'end'], ['button at the top', 'start']];
        for (const height of [812, 667, 568]) {
          for (const spec of FORMS) {
            // The first field and the summary are about 620px apart in Form A and 525px in Form B. Below
            // the 76px menu they cannot both be on a 667px (Form A) or 568px (both) phone; then the
            // focused field with its error takes priority. Asserted, so a layout change shows up here.
            const bothFit = height === 812 || (spec === FORM_B && height === 667);
            test(`${spec.id} at 375×${height}: field, its error${bothFit ? ' and the summary' : ''} in view after a refused tap`, async ({ page }) => {
              await page.setViewportSize({ width: 375, height });
              const f = await openForm(page, spec);
              const first = spec.order[0];
              for (const [label, block] of POSITIONS) {
                await page.reload();
                // The button is on screen, below the fixed menu. At the bottom edge, font metrics can leave
                // a fraction of a pixel of it below the viewport (as on the CI runner): allowed, up to 1px.
                const placed = await f.button.evaluate((el, b) => {
                  el.scrollIntoView({ block: b });
                  const r = el.getBoundingClientRect();
                  const menu = document.querySelector('.navbar').getBoundingClientRect().bottom;
                  return { belowMenu: r.top >= menu, onScreen: r.bottom <= window.innerHeight + 1 };
                }, block);
                expect(placed, label).toStrictEqual({ belowMenu: true, onScreen: true });
                await f.button.tap();
                await expect(f.status, label).toHaveText(FIX_FIELDS_MESSAGE);
                await expect(f.field(first), label).toBeFocused();
                await page.waitForTimeout(300); // let any scrolling finish
                const error = f.form.locator(`[id="${await f.field(first).getAttribute('aria-describedby')}"]`);
                const view = await page.evaluate(
                  ([fieldSel, errorSel]) => {
                    const box = (el) => el.getBoundingClientRect();
                    const menu = box(document.querySelector('.navbar')).bottom;
                    const inView = (el) => box(el).top >= menu && box(el).bottom <= window.innerHeight;
                    const field = document.querySelector(fieldSel);
                    const status = document.querySelector(fieldSel).closest('form').querySelector('[role="status"]');
                    return {
                      field: inView(field),
                      error: inView(document.querySelector(errorSel)),
                      status: inView(status),
                      fits: box(status).bottom - box(field).top <= window.innerHeight - menu,
                    };
                  },
                  [`[id="${await f.field(first).getAttribute('id')}"]`, `[id="${await error.getAttribute('id')}"]`],
                );
                expect(view, label).toStrictEqual({ field: true, error: true, status: bothFit, fits: bothFit });
                // Still usable: typing a valid value clears the error.
                await f.field(first).fill(VISITOR.name);
                await expect(f.field(first), label).not.toHaveAttribute('aria-invalid', 'true');
              }
            });
          }
        }
      });
    }

    test.describe('M4 a successful enquiry', () => {
      const pages = phone ? PAGES : [PAGES[0], PAGES.at(-1)];
      for (const [spec, path, interest] of pages) {
        test(`${spec.id} on ${path}: sent once with ${phone ? 'a tap' : 'a click'}, confirmation in view`, async ({ page, enquiryApi }) => {
          const api = await enquiryApi();
          const f = await openForm(page, spec, path);
          await f.fillValid();
          if (phone) await f.button.tap();
          else await f.button.click();
          await expect(f.status).toHaveText(spec.success(VISITOR.name));
          await expect(f.status).toBeInViewport({ ratio: 1 });
          expectRequests(api, 1);
          expect(api.requests[0].body).toStrictEqual(expectedBody(spec, {}, interest));
          expect(await overflow(page)).toBe(0);
        });
      }
    });
  });
}
