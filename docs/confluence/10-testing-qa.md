# 10. Testing and QA Report

| | |
|---|---|
| Documented commit | `3353a37` |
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

## 10.2 Backend test structure

`backend-mysql/jest.config.js` defines three Jest projects. Coverage is collected from `src/**/*.js` with a global threshold of 80 % for branches, functions, lines and statements.

| Project | Folder | Files | Needs DB | Content |
|---|---|---|---|---|
| `unit` | `tests/unit` | 18 | No | audit, configuration check (`check:config`), csv, database config, date ranges, `deploy/aws` files against the app, enquiry validation, env schema, lib helpers, lifecycle, logger, middlewares, OpenAPI document, password policy, rollback guard, security constants, SMS, SQL compatibility |
| `api` | `tests/api` | 3 | No | App wiring and error responses (`app.test.js`), safe error logging, proxy diagnostics |
| `integration` | `tests/integration` | 14 | Yes (`_test` DB) | admin, auth, enquiries, export, export dates, fresh start, limits vs schema, process signals, public submission, required-fields migration, rollback, schema, server, SMS |

### Integration safety guards

- `tests/integration/setupEnv.js` loads the git-ignored `.env.test` (CI sets variables directly), **deletes `FAST2SMS_API_KEY`**, and throws unless `DB_NAME` ends in `_test`.
- `tests/integration/resetDb.js` repeats the `_test` check before dropping and recreating tables.
- The real SMS transport refuses to send when `NODE_ENV=test`.

### Platform note

`tests/integration/process.test.js` has three signal-handling tests that are **skipped on Windows**. On Windows, `child.kill('SIGTERM')` terminates the child at once, so the graceful-shutdown handler cannot run. They run on Linux (CI).

## 10.3 Frontend tests (`frontend/tests`)

| File | Tests | Covers |
|---|---|---|
| `apiCsp.test.js` | 7 | Build-time CSP plugin: origin parsing; Render URL leaves output byte-identical; a new origin is added to `connect-src` only; missing CSP or `connect-src` fails loudly; missing or invalid `VITE_API_URL` warns and leaves the policy unchanged. (CRLF handling was checked manually during the audit; there is no dedicated CRLF test.) |
| `enquiryApi.test.js` | 6 | Base-URL normalisation, missing configuration, 201 handling, 400 field errors (known fields only), 429/403/413/5xx/timeout/network mapping, fixed rate-limit message |
| `enquiryValidation.test.js` | 10 | Client rules matching the backend |
| `securityHeaders.test.js` | 7 | Required headers and CSP directives in `public/_headers` |
| `regulatory.test.js` | 4 | AMFI ARN format check; disclaimer with and without an ARN; no `[XXXX]`-style placeholders in `src` or `public` |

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
- No load or performance test has been run.
- Compatibility with the production TiDB Cloud cluster version is not tested (local TiDB v8.5.1 and v8.5.3 only; production version unconfirmed).
- Frontend lint warnings (A11) and the dev-only backend audit findings (A12) are resolved (page 16).
