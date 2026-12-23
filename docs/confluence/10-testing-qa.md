# 10. Testing and QA Report

| | |
|---|---|
| Documented commit | `3353a37`; §10.1.2, §10.2, §10.3 and §10.6 updated for `main` at `1d231f3` (2026-12-23) |
| Evidence | GitHub Actions runs on `3353a37` (backend 48551100115, frontend 48551100284, secret-scan 48551100126), plus local runs during the readiness audit |
| Production testing | **None.** Tests never run against production; integration tests refuse any database whose name does not end in `_test` |

## 10.1 Results at a glance

| Suite | Environment | Result |
|---|---|---|
| Backend unit + API + integration (`npm run test:ci`) | GitHub Actions, disposable MySQL 8.0 | **592 / 592 passed**, 33 suites, coverage 100 % (gate 80 %) |
| Backend unit + API (`npm test`) | Local, no database | 317 / 317 passed |
| Backend integration | Local MySQL 8.0.46 (disposable) | 275 / 275 passed |
| Backend dependency audit (`--omit=dev --audit-level=high`) | CI | 0 vulnerabilities |
| Frontend tests (`node --test`) | CI | **30 / 30 passed** |
| Frontend lint (oxlint) | CI | 0 errors, 7 warnings |
| Frontend build + `_headers` comparison | CI | Passed |
| Frontend dependency audit | CI | 0 vulnerabilities |
| gitleaks tree scan (blocking) | CI | Passed |
| gitleaks history scan (report only) | CI | Job succeeded (findings are not blocking until item I4 is closed) |

> These numbers are for commit `3353a37`. Re-check the latest Actions runs before relying on them for a release.

### 10.1.1 After the AWS-readiness changes (local runs, 2026-12-12)

| Suite | Environment | Result |
|---|---|---|
| Backend `npm run test:ci` | Local, disposable MySQL 8.0 | **622 / 622 passed**, 35 suites, coverage 100 % |
| Backend unit + API (`npm test`) | Local, no database | 342 / 342 passed (21 suites) |
| Backend integration | Local MySQL 8.0 (disposable) | 280 / 280 passed (14 suites) |
| Backend on TiDB v8.5.3 (disposable, local) | Docker | 596 passed, 12 failed of 608 (run before the 14 `deploy/aws` file tests were added; they need no database). The 12 failures are known TiDB differences (CHECK constraints, `EXPLAIN` output, DATETIME metadata, rollback tests) and fail identically on `3353a37`. All new lockout and deactivation tests pass on TiDB. |
| Backend `npm audit --omit=dev --audit-level=high` | Local | 0 vulnerabilities (full audit also 0 since the `glob` / `minimatch` overrides, page 16 item A12) |
| Frontend tests | Local | **34 / 34 passed** |
| Frontend lint | Local | 0 errors, 7 warnings (unchanged) |
| Frontend build with the Render URL; `dist/_headers` = `public/_headers` | Local | Passed |
| Frontend `npm audit` | Local | 0 vulnerabilities |
| gitleaks (working tree and Git history) | Local, gitleaks 8.21.2 | No leaks |
| Deployment files | Ubuntu 24.04 container | `nginx -t`, live proxy checks, `systemd-analyze verify`, shellcheck, `rsyslogd -N1`, `logrotate -d`; actionlint clean on all workflows |
| Deployment rehearsal | Ubuntu 24.04 systemd container + TLS-only TiDB v8.5.3 | first deploy with migration gate, migrations, routine deploy, automatic rollback of a broken release, manual rollbacks, checksum and wrong-CA refusals, graceful stop: all as designed (three script bugs found and fixed) |

### 10.1.2 On `main` at `1d231f3` (local runs, 2026-12-23)

| Suite | Environment | Result |
|---|---|---|
| Backend `npx jest --runInBand --coverage` (unit + API + integration) | Local, disposable MySQL 8.4.13 | **715 / 715 passed**, 41 suites, coverage 100 % |
| Backend unit + API (`npm test`) | Windows 10 (owner's PC, Node 22) | 391 / 391 passed |
| Backend `npm audit` (all dependencies) | Local | 0 vulnerabilities |
| Frontend tests (`node --test`) | Local and Windows 10 | **117 / 117 passed** (17 files, §10.3) |
| Frontend lint (oxlint) | Local and Windows 10 | 0 warnings, 0 errors |
| Frontend build | Local | Passed; `dist/_headers` = `public/_headers` |
| Frontend `npm audit` | Local | 0 vulnerabilities |
| Browser check of the built site (Playwright + axe-core, not part of CI) | Local Chromium, 375 px and 1280 px, all 15 routes and the 404 page | No horizontal overflow, one `h1` per page, a distinct title per page, no console errors, no axe-core violations |
| `deploy/aws/scripts/verify-production.sh` against the live Render API and Netlify site (GET and CORS preflight only) | Production, read-only | 23 / 23 passed |

## 10.2 Backend test structure

`backend-mysql/jest.config.js` defines three Jest projects. Coverage is collected from `src/**/*.js` with a global threshold of 80 % for branches, functions, lines and statements.

| Project | Folder | Files | Needs DB | Content |
|---|---|---|---|---|
| `unit` | `tests/unit` | 20 | No | audit, configuration check (`check:config`), csv, database config, date ranges, database deadline, `deploy/aws` files against the app, emergency session revocation, enquiry validation, env schema, lib helpers, lifecycle, logger, middlewares, OpenAPI document, password policy, rollback guard, security constants, SMS, SQL compatibility |
| `api` | `tests/api` | 3 | No | App wiring and error responses (`app.test.js`), safe error logging, proxy diagnostics |
| `integration` | `tests/integration` | 18 | Yes (`_test` DB) | admin, admin cache and ranges, auth, database outage, emergency session revocation, enquiries, export, export dates, fresh start, limits vs schema, process signals, public submission, required-fields migration, rollback, schema, security, server, SMS |

### Integration safety guards

- `tests/integration/setupEnv.js` loads the git-ignored `.env.test` (CI sets variables directly), **deletes `FAST2SMS_API_KEY`**, and throws unless `DB_NAME` ends in `_test`.
- `tests/integration/resetDb.js` repeats the `_test` check before dropping and recreating tables.
- The real SMS transport refuses to send when `NODE_ENV=test`.

### Platform note

`tests/integration/process.test.js` has three signal-handling tests that are **skipped on Windows**. On Windows, `child.kill('SIGTERM')` terminates the child at once, so the graceful-shutdown handler cannot run. They run on Linux (CI).

`tests/unit/deployConfig.test.js` runs the deployment shell scripts with Bash. On Windows it uses Git for Windows' `bin\bash.exe`; if that is not found, the one test that needs Bash is skipped and its name says why (`SKIPPED: bash not found …`), so `npm test` reports 390 passed and 1 skipped. The executable bit of the scripts is checked from Git (`git ls-files -s`) on every platform. A working copy checked out before `.gitattributes` existed can still hold CRLF copies of LF-only files; `git ls-files --eol` lists them (`w/crlf` with `attr/text eol=lf`).

## 10.3 Frontend tests (`frontend/tests`)

| File | Tests | Covers |
|---|---|---|
| `accessibility.test.js` | 7 | Findings B5, B7, B8, B9: WCAG AA colour contrast of the brand red, one `<h1>` per page, skip link and one `<main>` landmark, keyboard-focusable loans carousel, footer heading levels |
| `apiCsp.test.js` | 7 | Build-time CSP plugin: origin parsing; Render URL leaves output byte-identical; a new origin is added to `connect-src` only; missing CSP or `connect-src` fails loudly; missing or invalid `VITE_API_URL` warns and leaves the policy unchanged. (CRLF handling was checked manually during the audit; there is no dedicated CRLF test.) |
| `cloudfront.test.js` | 15 | Planned S3 + CloudFront hosting: response headers policy generated from `_headers`, SPA routing function, distribution, bucket policy, OIDC trust, deploy and EC2 role permissions, `frontend-deploy` workflow |
| `content.test.js` | 10 | Approved homepage blog texts and article links, articles complete and without promises of returns, no Lorem Ipsum or dummy `#` links, FAQ answers, loan products, verified cities only, career listings unchanged and no dead Apply link |
| `enquiryApi.test.js` | 10 | Base-URL normalisation, missing configuration, 201 handling, 400 field errors (known fields only), 429/403/413/503/5xx/timeout/network mapping, fixed rate-limit message, 60 s wait without automatic retry (W2) |
| `enquiryValidation.test.js` | 10 | Client rules matching the backend |
| `externalLinks.test.js` | 2 | Links to other websites open in a new tab with `rel="noopener noreferrer"` |
| `footer.test.js` | 4 | Quick Links and legal links resolve to existing routes |
| `insuranceProducts.test.js` | 3 | Insurance product cards: titles, order, icons, no links to non-existent product pages |
| `legal.test.js` | 8 | Legal pages: routes, footer links, SEO, official text pinned by SHA-256, complete documents, official contact details and IRDAI licence |
| `navbar.test.js` | 7 | Dropdown and mobile menu: open/close on link choice, route change, Escape, outside click and focus out |
| `netlifyRouting.test.js` | 5 | `_redirects` and `_headers` behaviour: assets cached and 404 when missing, SPA fallback for page routes |
| `regulatory.test.js` | 4 | AMFI ARN format check; disclaimer with and without an ARN; no `[XXXX]`-style placeholders in `src` or `public` |
| `securityHeaders.test.js` | 8 | Required headers and CSP directives in `public/_headers`, including Google Fonts, the Maps embed and the API origin; `_redirects` asset 404 rule |
| `seo.test.js` | 8 | Title and description per route, sitemap and robots.txt, favicon, 404 route, no empty `<h1>` |
| `siteOrigin.test.js` | 5 | Build step that moves `robots.txt` and `sitemap.xml` to `VITE_SITE_ORIGIN` (unchanged when unset) |
| `slowNotice.test.js` | 4 | "Still sending…" notice after 8 s on the enquiry forms (W2) |
| **Total** | **117** | |

## 10.4 How to run (Windows PowerShell)

Backend unit and API tests (no database needed):

```powershell
cd backend-mysql
npm ci
npm test
```

Backend integration tests (disposable local MySQL; see page 12 for creating it):

```powershell
cd backend-mysql
# .env.test must point to a local database whose name ends in _test, for example fa_integration_test
npm run test:integration
npm run test:ci   # everything, with coverage gate
```

Frontend:

```powershell
cd frontend
npm ci
npm run lint
npm test
$env:VITE_API_URL = "https://advisor-group-mysql-api.onrender.com"; npm run build; Remove-Item Env:VITE_API_URL
```

## 10.5 Manual QA checklist (non-production)

| # | Check | Expected |
|---|---|---|
| 1 | Submit each website form with valid data (local stack) | 201; row in `enquiries`; outbox row `skipped/sms_disabled` |
| 2 | Submit with a 9-digit mobile, `0000000000`, missing email | Field errors shown, nothing stored |
| 3 | Submit 6 times within 10 minutes | Sixth returns 429 with the helpline message |
| 4 | Product page form pre-selects its interest | Enquiry stored under that business |
| 5 | Contact Us form | Enquiry stored as Unassigned |
| 6 | Admin login with a wrong password 5 times | Account locked 15 min; same 401 message throughout |
| 7 | Admin PATCH without `X-CSRF-Token` | 403 `CSRF_INVALID` |
| 8 | Viewer requests another company's enquiry | 404; `scope.denied` audit row |
| 9 | CSV export with a value starting with `=` | Cell prefixed with `'` |
| 10 | `GET /health` with the database stopped | 503 `{status:"error",db:"unavailable"}` |

## 10.6 Gaps

- There is no automated end-to-end browser test of the website forms.
- The browser check of §10.1.2 (responsive layout at 375 px and 1280 px, axe-core accessibility rules) was run by hand; it is not part of CI.
- The frontend tests measure no code coverage.
- No load or performance test has been run. Page weight was measured by hand on 2026-12-23 (§10.1.2 browser check): the largest pages were 8–9 MB, almost all images; with the WebP and JPEG versions of the largest images (same pictures, same layout) at most 3.3 MB. Images with real transparency stay PNG.
- Compatibility with the production TiDB Cloud cluster version is not tested (local TiDB v8.5.1 and v8.5.3 only; production version unconfirmed).
- Frontend lint warnings (A11) and the dev-only backend audit findings (A12) are resolved (page 16).
