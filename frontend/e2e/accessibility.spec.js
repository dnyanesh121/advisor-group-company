// K1–K5: keyboard use, names and states, live announcements, axe-core scans and visible
// focus, for both enquiry forms (desktop 1280×800; the phone layout is in mobile.spec.js).
// Known site issues, if any, are listed in e2e/support/knownIssues.js: exactly, never ignored.
import { expect, test } from './support/fixtures.js';
import { contrast, expectAxeClean, settledStyle } from './support/a11y.js';
import {
  BUSINESS_PAGES,
  FIELD_MESSAGES,
  FIX_FIELDS_MESSAGE,
  FORM_A,
  FORM_B,
  FORMS,
  MESSAGES,
  VISITOR,
  expectFieldError,
  expectRequests,
  expectedBody,
  openForm,
} from './support/forms.js';

test.use({ viewport: { width: 1280, height: 800 } });

const activeName = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el?.name || (el?.type === 'submit' ? 'submit' : `${el?.tagName}`);
  });

test.describe('K1 keyboard', () => {
  for (const spec of FORMS) {
    test(`${spec.id}: Tab and Shift+Tab move through the fields in visual order, then the button`, async ({ page }) => {
      const f = await openForm(page, spec);
      await f.field(spec.order[0]).focus();
      const forward = [await activeName(page)];
      for (let i = 0; i < spec.order.length; i += 1) {
        await page.keyboard.press('Tab');
        forward.push(await activeName(page));
      }
      expect(forward).toStrictEqual([...spec.order, 'submit']);

      const back = [];
      for (let i = 0; i < spec.order.length; i += 1) {
        await page.keyboard.press('Shift+Tab');
        back.push(await activeName(page));
      }
      expect(back).toStrictEqual([...spec.order].reverse());

      // Visual order matches: each control starts below or to the right of the previous one.
      const boxes = [];
      for (const name of spec.order) boxes.push(await f.field(name).boundingBox());
      boxes.push(await f.button.boundingBox());
      for (let i = 1; i < boxes.length; i += 1) {
        const prev = boxes[i - 1];
        const cur = boxes[i];
        expect(cur.y > prev.y + 1 || (Math.abs(cur.y - prev.y) <= 1 && cur.x > prev.x), `control ${i} after ${i - 1}`).toBe(true);
      }
    });

    test(`${spec.id}: an enquiry can be completed and sent with the keyboard alone (Enter on the button)`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi();
      const f = await openForm(page, spec);
      await f.field(spec.order[0]).focus();
      const typed = { name: VISITOR.name, mobile: VISITOR.mobile, email: VISITOR.email, subject: 'Keyboard only', message: VISITOR.message };
      for (const name of spec.order) {
        if (name === 'interest') {
          await expect(f.field('interest')).toHaveValue('Insurance');
          await page.keyboard.press('ArrowDown'); // the next business in the list
          await expect(f.field('interest')).toHaveValue('Mutual Funds');
        } else {
          await page.keyboard.type(typed[name]);
        }
        await page.keyboard.press('Tab');
      }
      expect(await activeName(page)).toBe('submit');
      await page.keyboard.press('Enter');

      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      expectRequests(api, 1);
      expect(api.requests[0].body).toStrictEqual(
        spec === FORM_A ? expectedBody(FORM_A, { interest: 'Mutual Funds' }) : expectedBody(FORM_B, { subject: 'Keyboard only' }),
      );
    });

    test(`${spec.id}: Space on the focused button sends the enquiry`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi();
      const f = await openForm(page, spec);
      await f.fillValid();
      await f.button.focus();
      await page.keyboard.press('Space');
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      expectRequests(api, 1);
    });

    test(`${spec.id}: Enter in a text field sends the enquiry; Enter in Message adds a new line`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi();
      const f = await openForm(page, spec);
      await f.fillValid({ message: 'First line' });
      await f.field('message').press('End');
      await f.field('message').press('Enter');
      await page.keyboard.type('Second line');
      await expect(f.field('message')).toHaveValue('First line\nSecond line');
      await page.waitForTimeout(200);
      expectRequests(api, 0);

      await f.field('email').press('Enter');
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      expectRequests(api, 1);
      expect(api.requests[0].body.message).toBe('First line\nSecond line');
    });

    test(`${spec.id}: Enter on an invalid form moves focus to the first invalid field`, async ({ page, enquiryApi }) => {
      const api = await enquiryApi();
      const f = await openForm(page, spec);
      await f.fill({ name: VISITOR.name, message: VISITOR.message });
      await f.field('message').focus();
      await f.field('name').press('Enter');
      const firstInvalid = spec.order.find((n) => n === 'mobile' || n === 'email');
      await expect(f.field(firstInvalid)).toBeFocused();
      await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE);
      expectRequests(api, 0);
    });
  }
});

test.describe('K2 names, labels and error states', () => {
  for (const spec of FORMS) {
    test(`${spec.id}: every field has its visible label as accessible name; ids are unique`, async ({ page }) => {
      const f = await openForm(page, spec);
      for (const name of spec.order) {
        const field = f.field(name);
        await expect(field).toHaveAccessibleName(spec.labels[name]);
        const id = await field.getAttribute('id');
        await expect(page.locator(`label[for="${id}"]`)).toHaveText(spec.labels[name]);
        if (spec.required.includes(name)) await expect(field).toHaveAttribute('required');
        else await expect(field).not.toHaveAttribute('required');
        await expect(field).not.toHaveAttribute('aria-invalid');
        await expect(field).not.toHaveAttribute('aria-describedby');
      }
      await expect(f.button).toHaveAccessibleName(spec.button);
      await expect(f.button).toHaveAttribute('type', 'submit');
      const duplicates = await page.evaluate(() => {
        const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
        return ids.filter((id, i) => ids.indexOf(id) !== i);
      });
      expect(duplicates).toStrictEqual([]);
    });

    test(`${spec.id}: aria-invalid and aria-describedby are set with the error and removed once it is fixed`, async ({ page }) => {
      const f = await openForm(page, spec);
      await f.submit();
      for (const name of spec.required) {
        const message = { name: FIELD_MESSAGES.nameRequired, mobile: FIELD_MESSAGES.mobileRequired, email: FIELD_MESSAGES.emailRequired, message: FIELD_MESSAGES.messageRequired }[name];
        await expectFieldError(f, name, message);
      }
      const ids = await Promise.all(spec.required.map((n) => f.field(n).getAttribute('aria-describedby')));
      expect(new Set(ids).size).toBe(ids.length);

      await f.field('email').fill('not-an-email');
      await expectFieldError(f, 'email', FIELD_MESSAGES.emailInvalid);
      await f.field('email').fill(VISITOR.email);
      await expect(f.field('email')).not.toHaveAttribute('aria-invalid');
      await expect(f.field('email')).not.toHaveAttribute('aria-describedby');
      await expect(f.form.locator(`[id="${ids[spec.required.indexOf('email')]}"]`)).toHaveCount(0);
    });
  }
});

test.describe('K3 the status line is a polite live region that is updated in place', () => {
  for (const spec of FORMS) {
    test(`${spec.id}: present and empty from the start, one element for every state`, async ({ page, enquiryApi }) => {
      await enquiryApi({ answers: [{ status: 500 }, { status: 201 }] });
      const f = await openForm(page, spec);
      await expect(f.status).toHaveCount(1);
      await expect(f.status).toHaveAttribute('aria-live', 'polite');
      await expect(f.status).toHaveText('');
      await expect(page.getByRole('alert')).toHaveCount(0);
      const region = await f.status.elementHandle();
      const same = () => f.status.evaluate((el, original) => el === original, region);

      await f.submit(); // validation
      await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE);
      expect(await same()).toBe(true);

      await f.fillValid();
      await expect(f.status).toHaveText(''); // cleared once every field is fixed
      await f.submit(); // server error
      await expect(f.status).toHaveText(MESSAGES.server);
      expect(await same()).toBe(true);

      await f.submit(); // success
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      expect(await same()).toBe(true);
      await expect(f.status).toHaveAttribute('aria-live', 'polite');
    });
  }
});

test.describe('K4 axe-core: WCAG 2.2 A/AA and best practices, whole page', () => {
  const pages = [...BUSINESS_PAGES.map((p) => [FORM_A, p.path]), [FORM_B, FORM_B.path]];
  for (const [spec, path] of pages) {
    test(`${spec.id} on ${path}: empty form`, async ({ page }) => {
      await openForm(page, spec, path);
      await expectAxeClean(page, { label: `${path} empty` });
    });
  }
  for (const spec of FORMS) {
    test(`${spec.id}: validation errors shown`, async ({ page }) => {
      const f = await openForm(page, spec);
      await f.submit();
      await expect(f.status).toHaveText(FIX_FIELDS_MESSAGE);
      await expectAxeClean(page, { label: `${spec.path} errors` });
    });

    test(`${spec.id}: server error shown`, async ({ page, enquiryApi }) => {
      await enquiryApi({ status: 503 });
      const f = await openForm(page, spec);
      await f.fillValid();
      await f.submit();
      await expect(f.status).toHaveText(MESSAGES.unavailable);
      await expectAxeClean(page, { label: `${spec.path} server error` });
    });

    test(`${spec.id}: success shown`, async ({ page, enquiryApi }) => {
      await enquiryApi();
      const f = await openForm(page, spec);
      await f.fillValid();
      await f.submit();
      await expect(f.status).toHaveText(spec.success(VISITOR.name));
      await expectAxeClean(page, { label: `${spec.path} success` });
    });
  }
});

test.describe('K5 keyboard focus is clearly visible', () => {
  const WHITE = 'rgb(255, 255, 255)';
  for (const spec of FORMS) {
    test(`${spec.id}: every field shows a focus border of at least 3:1, the button a 2 px outline`, async ({ page }) => {
      const f = await openForm(page, spec);
      const props = ['border-top-color', 'box-shadow', 'outline-style', 'outline-width', 'outline-color', 'background-color'];
      await page.locator('body').click({ position: { x: 1, y: 1 } });
      for (const name of spec.order) {
        const field = f.field(name);
        const before = await settledStyle(field, props);
        await field.focus();
        await expect(field).toBeFocused();
        const after = await settledStyle(field, props);
        const outline = after['outline-style'] !== 'none' && Number.parseFloat(after['outline-width']) >= 2;
        const border = after['border-top-color'] !== before['border-top-color'];
        expect(outline || border, `${name}: focus changes the outline or the border`).toBe(true);
        if (!outline) {
          // The focus border stands out from the field background and from the unfocused border.
          expect(contrast(after['border-top-color'], after['background-color'] || WHITE), `${name}: focus border vs background`).toBeGreaterThanOrEqual(3);
          expect(contrast(after['border-top-color'], before['border-top-color']), `${name}: focused vs unfocused border`).toBeGreaterThanOrEqual(3);
        }
        await field.blur();
      }

      // The button, reached with Tab (:focus-visible).
      await f.field(spec.order.at(-1)).focus();
      await page.keyboard.press('Tab');
      await expect(f.button).toBeFocused();
      const button = await settledStyle(f.button, props);
      expect(button['outline-style']).toBe('solid');
      expect(Number.parseFloat(button['outline-width'])).toBeGreaterThanOrEqual(2);
      const behind = await f.form.evaluate((form) => getComputedStyle(form.closest('section, form')).backgroundColor);
      const background = /rgba\(\d+, \d+, \d+, 0\)/.test(behind) ? WHITE : behind;
      expect(contrast(button['outline-color'], background), 'button outline vs background').toBeGreaterThanOrEqual(3);
    });
  }
});
