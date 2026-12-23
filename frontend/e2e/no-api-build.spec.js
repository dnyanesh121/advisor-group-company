// E8: a build made without VITE_API_URL (dist-e2e-noapi, project "no-api-build"). The forms
// must say the service is not available, keep the visitor's values and send nothing: the
// network guard fails the test on any request outside the local server, including to the
// test API, which no mock answers here.
import { expect, test } from './support/fixtures.js';
import { expectProductionHeaders } from './support/headers.js';
import { FORMS, HELPLINE, MESSAGES, expectNoFieldErrors, openForm } from './support/forms.js';

for (const spec of FORMS) {
  test(`E8 ${spec.id}: no API configured — "not available" message, nothing sent, values kept`, async ({ page, network }) => {
    const sent = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET') sent.push(`${r.method()} ${r.url()}`);
    });
    const consoleErrors = [];
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

    const f = await openForm(page, spec);
    expectProductionHeaders(f.response, spec.path, { apiOrigin: null });
    await f.fillValid();
    const typed = await f.values();
    await f.submit();

    await expect(f.status).toHaveText(MESSAGES.config);
    await expect(f.status).toContainText(HELPLINE);
    await expect(f.status).not.toContainText('VITE_API_URL'); // the developer text is never shown in a production build
    expect(await f.values(), 'values kept').toStrictEqual(typed);
    await expectNoFieldErrors(f);
    await expect(f.button).toBeEnabled();
    await page.waitForTimeout(300);
    expect(sent, 'no request was sent').toStrictEqual([]);
    expect(network.unmocked).toStrictEqual([]);
    // The configuration problem is logged for the site owner, without the visitor's details.
    expect(consoleErrors.some((t) => t.includes('VITE_API_URL is missing or invalid'))).toBe(true);
    for (const value of Object.values(typed).filter((v) => v.length > 3)) {
      expect(consoleErrors.join('\n')).not.toContain(value);
    }
  });
}
