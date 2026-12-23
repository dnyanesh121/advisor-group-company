# Browser (E2E) tests

Playwright tests for the two public enquiry forms:

- **Form A** (`Contactus.jsx`) on the five business pages;
- **Form B** (`Getintouch.jsx`) on `/contact-us`.

They run against a local build of the site with a **mocked API**. No test can reach the production API or send a real enquiry.

They run in CI as the `e2e` job of `.github/workflows/frontend-ci.yml`, in strict accessibility mode.

## What is tested

| File | Tests | What it covers |
|---|---|---|
| `smoke.spec.js` | 2 | Each form submits once to the mocked API |
| `submit.spec.js` | 16 | Successful submissions on every page; exact request body; confirmation; form reset |
| `validation.spec.js` | 65 | Field rules and limits, browser-side refusals, error messages, focus |
| `api-errors.spec.js` | 51 | 400 / 403 / 413 / 415 / 429 / 500 / 503, timeouts, network failures, malformed answers |
| `duplicate-timing.spec.js` | 24 | Double submission, the 8 s "still sending" notice, the 60 s timeout (simulated time) |
| `no-api-build.spec.js` | 2 | A build without `VITE_API_URL`: the forms show "service not available" |
| `accessibility.spec.js` | 30 | axe-core (WCAG 2.0/2.1/2.2 A and AA, plus best practice), labels, keyboard, focus, live regions, contrast |
| `mobile.spec.js` | 38 | Phone (375×812, touch) and desktop layout; touch-target sizes; messages in view after a refused submission, from three scroll positions and at heights of 812, 667 and 568 px |
| `xss.spec.js` | 49 | HTML and script payloads in every text field and in server answers are shown as plain text; the Content-Security-Policy blocks injected code |

That is 277 tests in all.

## Install

Node 22 is required, as for the rest of the frontend.

```bash
cd frontend
npm ci
npx playwright install --with-deps chromium
```

Notes:

- `@playwright/test` is pinned to an exact version, and `npx playwright install` downloads the matching Chromium.
- On Linux, `--with-deps` installs the system libraries Chromium needs. Leave it out if they are already there, or on macOS and Windows.
- Use `npx playwright …`, not `npx playwright-core …`. A newer `playwright-core` is installed at the top level as a peer of `@axe-core/playwright`, but the tests do not use it.

## Run

```bash
npm run test:e2e
```

- One file: `npx playwright test e2e/xss.spec.js`
- Tests whose name matches some text: `npx playwright test -g "Form B"`
- Interactive runner: `npx playwright test --ui`
- With a visible browser: `npx playwright test --headed`

`playwright.config.js` starts two local servers by itself:

- **Port 4317:** a build with `VITE_API_URL=https://api.e2e.test`, in `dist-e2e/`.
- **Port 4318:** a build with no API URL, in `dist-e2e-noapi/`.

Set `E2E_PORT` to use other ports (the second server uses `E2E_PORT + 1`). An existing server on those ports is never reused, because it could be a dev server pointed at a real API.

Both servers apply the production `public/_headers` (including the CSP) and `public/_redirects`, as Netlify does.

## Strict accessibility mode

```bash
E2E_A11Y_STRICT=1 npm run test:e2e
```

`e2e/support/knownIssues.js` can list accessibility or mobile issues that are known but not yet fixed. Each entry must say exactly where the issue occurs.

| Mode | A listed issue | An issue that is not listed | A listed issue that is fixed |
|---|---|---|---|
| Normal | Tolerated, and recorded on the test | Fails the test | Fails the test, asking for the entry to be removed, so the list cannot go stale |
| Strict (`E2E_A11Y_STRICT=1`) | Fails the test | Fails the test | Fails the test |

The list is currently **empty**: the five issues found when the tests were written were fixed. CI always runs in strict mode.

## API mocking and network isolation

**The test API name**
- The tested build calls `https://api.e2e.test`. `.test` is a reserved top-level domain, so the name does not exist on the internet.
- The tests answer it inside the browser with `page.route` (`e2e/support/mockApi.js`).
- The mock adds the same CORS headers the real backend sends and records every request body.
- A test can choose the answer to each request: status, body, delay, a held answer, or a dropped connection.

**The network guard** (`e2e/support/fixtures.js`) runs automatically in every test and checks every request:

| Request | What happens |
|---|---|
| The local site | Allowed |
| `api.e2e.test` with no mock answer | Fails the test |
| The production API or site (`onrender.com`, `render.com`, Netlify, the company domain, AWS, CloudFront) | Blocked, and fails the test |
| Google Fonts and the Google Maps embed | Blocked and recorded only |
| Any other host | Blocked, and fails the test |

Service workers are blocked.

**Build checks.** The local server refuses to serve a build that names a production host, or a mocked build whose CSP or bundle does not point at `api.e2e.test`.

**What this means:** no test sends an enquiry, needs a secret or a database, or reaches anything outside the runner.

**Simulated time.** `page.clock` drives the "still sending" notice. Playwright's clock cannot drive the browser's own request timeout, so `e2e/support/clock.js` moves the 60 s request timeout onto the simulated clock, in the test only.

## Failures

- **Locally:** a failed test prints the assertion and the request log. Run `npx playwright show-report` after a run with `CI=1` to open the HTML report.
- **In CI:**
  - a failed test is run once more, only to record a trace;
  - the run fails even if the retry passes (`failOnFlakyTests`);
  - the HTML report and traces are uploaded as the `playwright-report` artifact;
  - a final step checks that every test ran and passed: none skipped, flaky or failed.

## Limitations

- **Chromium only**, with phone emulation (viewport, touch, mobile mode). No Firefox or WebKit, and no real iOS or Android browsers.
- **Mocked API only.** The frontend–backend contract is pinned on both sides: the request bodies are asserted here, and the backend's own tests check its answers. A real end-to-end run against a staging API is not part of this suite.
- **axe-core finds only part of WCAG.** It does not check placeholder-text contrast, and some results need manual review (for example, contrast over gradients and images). Manual and screen-reader testing are still needed.
- **There is no admin UI in this repository.** How stored enquiries are displayed is covered by the backend tests: JSON-only answers and CSV formula escaping.
- **XSS:** 13 representative payloads, not an exhaustive fuzzing list. URL-based inputs (path, query, hash) were reviewed in the code, not browser-tested.
- **Short phones:** on a short phone (667 px or less for Form A, 568 px for Form B), the first invalid field and the summary under the button cannot both be on screen. The field and its error are kept in view, and screen readers still announce the summary. The tests check exactly this.
- **iPhone zoom:** form fields use 13–14 px text, so iOS zooms in when a field is focused. Not treated as a failure.
