# Production readiness report: Advisor Group Company

| | |
|---|---|
| Repository | `dnyanesh121/advisor-group-company` |
| Audited code | `main` at `b830b7489f9ebc6c4cc3ee8a27b18fdc5d9d0292` (PR #9 merged), plus the uncommitted fixes listed in section 3 |
| Working copy | `/home/user/aws-ready` (worktree switched from `release/aws-readiness-and-content` to `main` by fast-forward; no file changed by the switch) |
| Date | 2026-12-12 |
| Status | **Historical snapshot** of 2026-12-12. Items closed since then are not removed here; the current open items are tracked in [`docs/confluence/16-known-issues-pending-decisions.md`](docs/confluence/16-known-issues-pending-decisions.md) |
| Production actions | **None.** Nothing was deployed, committed, pushed or merged. No AWS, Render, Netlify, DNS or TiDB setting was read with credentials or changed. No migration was run against production and no production data was touched. The only production contact was the read-only `verify-production.sh` (GET and CORS preflight requests only). |
| Data used in tests | Disposable local MySQL 8.0 and TiDB v8.5.3 containers with random passwords that were never printed; synthetic test data only. |

## 1. Verdict

| Area | Verdict | Basis |
|---|---|---|
| **CODE READY** | **YES** for application, security, database and deployment code, once the uncommitted fixes of section 3 are reviewed and merged. Business content inputs are still open (section 6, C1–C4). | Backend 624/624 tests on MySQL 8.0, 100 % coverage; same 12 known, investigated differences on TiDB v8.5.3 as before; frontend 52/52 tests, lint 0 warnings/0 errors, production build clean; all 6 enquiry flows pass end to end locally; shellcheck, `nginx -t`, systemd verify clean; no secrets (working tree and full Git history); 0 vulnerabilities in production dependencies. |
| **INFRASTRUCTURE READY** | **NO** | No AWS account, instance, Elastic IP, IAM role, Secrets Manager secret, CloudWatch alarm, DNS record or certificate exists yet. TiDB access for EC2, least-privilege accounts and backup verification are not done (section 6). |
| **PRODUCTION GO-LIVE READY** | **NO** | Needs the infrastructure above, the approval gates G1–G9 of `backend-mysql/docs/GO_LIVE_PRODUCTION.md`, and a passing zero-traffic validation on the new server before the Netlify switch. |

The site and API that are live today (Netlify + Render + TiDB Cloud) keep working unchanged:
`verify-production.sh` against them: **23/23 passed** at the end of this audit.

## 2. Scope and method

1. **Application:** all 11 routes and the unknown-route behaviour; all enquiry forms; validation,
   error, loading and empty states; links; responsiveness at 1366 px, iPhone 12 and 320 px.
   Checked in a real browser (Playwright, Chromium) against the **production build** with a local
   API and a disposable database.
2. **Backend security:** authentication, authorisation, permissions, sessions and cookies, lockout,
   rate limits, CORS, CSP and headers, input validation, every SQL statement built from strings,
   log redaction, error responses.
3. **Database:** migrations, rollback guard, transactions, query construction, TiDB compatibility
   (full integration suite on TiDB v8.5.3).
4. **Frontend:** API URL and CSP wiring, build output scan, SEO metadata, sitemap and robots.
5. **Deployment:** scripts, nginx, HTTPS, systemd, Secrets Manager, CloudWatch, health checks,
   rollback, runbook against scripts (the runbook was also reviewed line by line before PR #9).
6. **Testing:** everything in section 5.

## 3. Issues found and fixed (uncommitted, in `/home/user/aws-ready`)

| # | Severity | Issue | Evidence | Fix | Verified by |
|---|---|---|---|---|---|
| F1 | **Medium** (privacy) | nginx wrote the **full query string** to `/var/log/nginx/fa-api.access.log`, which the CloudWatch agent ships for 30 days. Admin searches and export filters (`?q=…`) can contain a customer's mobile number or e-mail. The app itself deliberately logs the path only. | nginx default `combined` format logs `$request`; reproduced with `?q=9876543210` | `deploy/aws/nginx/fa-api.conf`: `log_format fa_api_noquery` (path without query, no referer, same field layout as `combined`) on both servers | Real nginx 1.24 on Ubuntu 24.04: 0 log lines with query strings or test PII; the 5xx alarm's metric filter `[ip, id, user, ts, request, status=5*, ...]` still matches a 502 line; `nginx -t` (the CI step) passes; new unit test |
| F2 | **Medium** (performance) | About page hero `about-us.jpg` was **16.3 MB** (7500×4219 stock photo), loaded on every visit to `/about`, including on phones | build output | Resized to 2560×1440, progressive JPEG q82, EXIF copyright kept: **362 KB** | build output; test `about-us.jpg < 1 MB`; page renders at all widths |
| F3 | **Medium** | Unknown URLs (for example `/insurance/travel`) showed a **blank page**: no catch-all route | live site returns HTTP 200 and an empty page; local crawl: 0 characters | `NotFound` page (navbar, message, link home, footer) on `path='*'`; `noindex` meta for it (Netlify still answers 200 because of the single-page-app fallback) | crawl: `/no-such-page` → h1 "Page not found", `robots: noindex`; test |
| F4 | **Medium** (SEO) | Every page had the **same title**, ending in a stray `", "`, and **no meta description** | built `index.html`; crawl | `src/config/seo.js` (title and description per route, taken from the pages' own wording) + `RouteMeta` component; default title and description in `index.html` | crawl: 12 distinct titles, descriptions 44–181 characters; tests keep the list in step with the routes |
| F5 | Low | **Favicon broken**: `index.html` pointed to `./src/assets/logonew.png`, which does not exist (the logo is in `BannerImg/`), declared as SVG | live URL returns the HTML app shell | Points to `/src/assets/BannerImg/logonew.png` (`image/png`); Vite now fingerprints it | build: `/assets/logonew-DTjHvXX2.png`, `image/png`; test |
| F6 | Low (SEO) | No `robots.txt` or `sitemap.xml`: both URLs returned the HTML app shell | live check | `public/robots.txt` (allow all, sitemap link) and `public/sitemap.xml` (the 11 routes) on `https://advisor-group-company.netlify.app` | preview: 200 `text/plain` / `text/xml`; tests compare the sitemap with the routes |
| F7 | Low (SEO, accessibility) | About, Events, Blogs, Career and Contact rendered an **empty `<h1>`** (hero without text) | crawl | `PageHero` takes a `title`, rendered as a visually hidden `<h1>` when the hero shows no text; `.sr-only` utility class | crawl: exactly one h1 per page; test |
| F8 | Low | Vite template leftovers in `public/`: `favicon.svg` (Vite logo) and `icons.svg` (template icon sprite), referenced nowhere | grep | Removed | test |
| F9 | Low | 5 lint warnings (unused variables and imports) | `oxlint` | Removed unused `link` destructuring (2), unused `HeroSlider` import, unused `href` import; `active` state renamed `[, setActive]` (same behaviour) | `oxlint`: 0 warnings, 0 errors |
| F10 | Low | Customer-facing tooltip "10 digit mobile number daalo" (informal developer text) on two forms | grep | "10-digit mobile number" | grep |
| F11 | Low | Code comment said the 20-failure account lock was "awaiting approval"; it was approved on 2026-12-12 | `src/config/security.js` | Comment corrected (no value changed) | review |
| F12 | Low (docs) | Deployment guide did not describe the nginx log handling | — | `DEPLOYMENT_AWS.md` section 11 updated (access-log format, error-log caveat, 90-day retention in the agent config) | review |

Files changed: `deploy/aws/nginx/fa-api.conf`; `backend-mysql/src/config/security.js` (comment);
`backend-mysql/tests/unit/deployConfig.test.js` (+1 test); `backend-mysql/docs/DEPLOYMENT_AWS.md`;
frontend: `index.html`, `src/App.jsx`, `src/index.css`, `src/components/common/{Navbar,PageHero}.jsx`,
`src/components/{Contactus,ContactUs/Getintouch,Insurance/InsuranceProducts,MutualFund/MutualInvest}.jsx`,
`src/pages/{About,BlogMedia,Careeer,ContactUs,EventNews,Insurance}.jsx`,
`src/assets/AboutUs/about-us.jpg`; new: `public/robots.txt`, `public/sitemap.xml`,
`src/config/seo.js`, `src/components/common/RouteMeta.jsx`, `src/pages/NotFound.jsx`,
`src/css/NotFound.css`, `tests/seo.test.js`; deleted: `public/favicon.svg`, `public/icons.svg`.
No functionality was removed. No application behaviour, API, schema or security setting changed.

## 4. Issues found and not changed (recorded)

| # | Severity | Issue | Recommendation |
|---|---|---|---|
| N1 | Medium (performance) | 11 other images are 1.0–1.85 MB PNG photos (page banners and the four Web and Digital images) | Convert to WebP/JPEG at display size (designer, or a follow-up change after visual sign-off) |
| N2 | Low | Netlify answers unknown paths with HTTP 200 (single-page-app fallback); now a real 404 page with `noindex`, but the status code is still 200 | Optional: list the 11 routes in `_redirects` with status 200 and end with `/* /index.html 404` |
| N3 | Low | nginx's **error** log can still hold a full request line (with query) when an upstream error occurs; kept 90 days in CloudWatch | Shorten its retention (decision AWS-10) |
| N4 | Low | While Render and EC2 both run, the in-memory rate limits count per server (up to twice the limit by calling both URLs) | Ends when Render is retired (gate G9) |
| N5 | Low | 18 moderate advisories in **development-only** Jest dependencies (`glob`, `minimatch`); never installed on the server (`npm ci --omit=dev`) | Update Jest when a fixed major is available |
| N6 | Info | `PROXY_DIAGNOSTICS` code is temporary by design, off by default, refused-with-warning by `check:config` | Remove after the AWS proxy chain is verified (A6) |
| N7 | Info | Unused file `frontend/src/js/Insurance.js` (not imported, not in the bundle) | **Done** (2026-12-19, removed in the post-Dependabot documentation change) |
| N8 | Info | Homepage carousel has one `<h1>` per slide (hidden slides are `aria-hidden`) | Acceptable; optional: `<h2>` for slides 2–5 |
| N9 | Business | `about-us.jpg` carries the EXIF copyright "Rawpixel Ltd." | Confirm the image licence |
| N10 | Business | External links could not be checked from this environment (its network blocks them): firstadvisorsinsurance.com, webanddigitalsolutions.ca, the Facebook/Instagram/LinkedIn profiles, the Google Maps embed, and `first-advisor-{loans,mutual-fund,real-estate}.netlify.app` (probably among the eight extra Netlify sites, which are built without this site's security headers) | Click through once; decide whether the extra Netlify sites stay |
| N11 | Business | `public/sitemap.xml`, `robots.txt` and `src/config/seo.js` use `https://advisor-group-company.netlify.app` | Update if a custom domain is added (E4) |
| N12 | Repository | Branch protection on `main` is not enabled | **Done 2026-12-22:** `main` requires `required checks passed` and `gitleaks (current tree, blocking)` (no required review, by the owner's decision). **Earlier note, 2026-12-19:** require the always-running checks `required checks passed` (`ci-gate`) and `gitleaks (current tree, blocking)`, plus a review. Do not require the path-filtered workflows directly: a pull request that does not touch their paths would wait for them forever (`docs/confluence/11-ci-cd.md` §11.0) |

## 5. Tests and checks (exact commands and results)

All runs on 2026-12-12 in this environment.

| # | What | Command | Result |
|---|---|---|---|
| T1 | Backend suite, baseline `main` `b830b74` (clean export, disposable MySQL 8.0) | `npm ci && npm audit --omit=dev --audit-level=high && npm run test:ci` with `NODE_ENV=test`, MySQL in Docker | 0 vulnerabilities; **623/623**, 35 suites |
| T2 | Backend suite **with the fixes** | same | 0 vulnerabilities; **624/624**, 35 suites; coverage 100 % (1506/1506 statements, 822/822 branches) |
| T3 | Backend integration suite on **TiDB v8.5.3** (disposable, unistore) | `npx jest --selectProjects integration --runInBand` | **268/280**; the 12 failures are **identical** to the earlier, investigated list (EXPLAIN format, CHECK constraints not enforced by TiDB, `DATETIME` precision reported as text, migration tests that depend on those); none affects production behaviour (`database/TIDB-PRODUCTION.md` section 6) |
| T4 | Backend dependency audit, all dependencies | `npm audit` | 18 moderate, all through `jest` (development only); production: 0 |
| T5 | Frontend tests, baseline | `npm test` | 44/44 |
| T6 | Frontend tests with the fixes | `npm test` | **52/52** (+8 in `tests/seo.test.js`) |
| T7 | Frontend lint | `npm run lint` (`oxlint`) | baseline 0 errors / 5 warnings → **0 errors / 0 warnings** |
| T8 | Frontend production build | `VITE_API_URL=https://advisor-group-mysql-api.onrender.com npm run build` | OK; JS 422.6 kB (142.8 kB gzip), CSS 50.1 kB; `dist` 27 MB (was ≈ 43 MB); `_headers` identical to `public/_headers` (CSP `connect-src` = Render) |
| T9 | Build output scan | grep of `dist/assets/*.js` and `index.html` for localhost/private IPs, test data, placeholder text, keys | none from the application (only library internals: react-router and axios use `http://localhost` as a URL-parsing base) |
| T10 | Frontend dependency audit | `npm audit` | 0 vulnerabilities |
| T11 | Browser check of the production build (Playwright) | 11 routes + unknown route × 3 viewports (1366 px, iPhone 12, 320 px) | all render; no horizontal overflow; no broken images; every image has `alt`; no console errors (the Google Maps embed is blocked by this environment's network only) |
| T12 | Enquiry flows end to end (local API + disposable MySQL + production build) | empty submit, then a valid submit, on all six forms | empty submit: 4 field errors, **no request sent**; valid submit: success message; database rows: Insurance 1, Mutual Funds 1, Loans 1, Real Estate 1, Web and Digital 1, Unassigned (Contact page) 1; the 6th submission from one IP within 10 minutes was refused with the rate-limit message, as designed |
| T13 | ShellCheck (as CI) | `shellcheck -S warning` on the 8 scripts | clean |
| T14 | nginx (the CI step) | `nginx -t` on Ubuntu 24.04 with a throw-away certificate | successful |
| T15 | systemd unit (the CI step) | `systemd-analyze verify` | OK |
| T16 | Deploy-config unit tests | part of T2 | pass (+1 test for F1) |
| T17 | CloudWatch agent config | `jq` | valid; ships `app.log`, nginx access and error logs |
| T18 | Secret scan | `gitleaks dir .` and `gitleaks git .` (full history) | no leaks (note: gitleaks' default rules do not detect the old `MONGO_URI` in history; S1 stays open) |
| T19 | Live read-only check of today's production | `deploy/aws/scripts/verify-production.sh --api https://advisor-group-mysql-api.onrender.com --frontend https://advisor-group-company.netlify.app` | **23/23 passed** |

### Review results without issues

* **Authentication and authorisation:** deny-by-default admin router (origin check → JSON only →
  login → session → per-session limit → CSRF → temporary-password gate → permission → company
  scope); every mutating route needs a permission; the enquiry `PATCH` schema is strict and
  non-empty, so its permission check always applies.
* **Passwords and sessions:** argon2id (19 MiB, t=2); session cookie `HttpOnly`,
  `SameSite=Strict`, `Secure` through the `__Host-` prefix, which production enforces; idle
  timeout 30 min, absolute 8 h.
* **Lockout and limits:** 5 failures per account per source IP, 20 per account (approved),
  15 min; enquiries 5 per 10 min per IP (seen working in T12); login 10 per 15 min per IP; admin
  API 300 per 15 min per session; CSV export 10 per hour per user.
* **CORS, CSP and headers:** exact-origin allow-list, HTTPS-only in production; strict API CSP;
  site CSP with only the needed external origins (verified live in T19).
* **SQL:** every statement uses bound parameters; the only interpolated fragments are constant
  column lists, whitelisted sort orders (`z.enum`) and constant conditions; LIKE wildcards are
  escaped.
* **Logs and errors:** pino redaction of credentials, cookies, CSRF token, bodies and passwords;
  the request log holds the path only; error responses never contain stack traces or SQL.
* **Configuration:** production refuses a database connection without TLS, non-HTTPS origins
  and a session cookie without `__Host-`.
* **Database:** transactions around enquiry submission and admin changes; forward-only
  production migrations with a guarded rollback that refuses the initial schema; the pending
  migration `20261207000001` is compatible with the code already live.
* **Deployment:** release from the CI-gated workflow, checksum check, migration gate (exit 3),
  pre-flight `check:config --db`, health check, automatic switch-back, manual rollback; the
  runbook commands match the scripts (reviewed before PR #9).

## 6. Remaining external blockers

| # | Blocker | Owner |
|---|---|---|
| X1 | AWS account, billing, root MFA, region, instance type (AWS-0/1/2) | AWS owner |
| X2 | API host name and access to its DNS zone (AWS-3) | Business |
| X3 | Operator access (Session Manager) and who may deploy (AWS-5/6) | AWS owner |
| X4 | TiDB Cloud: IP access list for the Elastic IP (or PrivateLink) (AWS-16) | TiDB owner |
| X5 | Least-privilege runtime and migration accounts; what Render uses today; rotation of the broad credential at Render retirement (DB-1) | TiDB owner |
| X6 | TiDB backups, retention and point-in-time recovery confirmed; RPO/RTO (AWS-7); one restore drill | TiDB owner |
| X7 | Production migration state: `20261207000001` was not applied on 2026-12-07; current state unknown | TiDB owner (read-only check first) |
| X8 | Secrets Manager secrets and rotation policy (AWS-11) | AWS owner |
| X9 | Alarm recipients, log retention, external health check (AWS-9/10) | Business |
| X10 | Render retention period after the cutover (AWS-17) | Business |
| X11 | Old MongoDB Atlas user confirmed deleted (S1) | Business |
| X12 | Website origins, including any custom domain (E4) | Business |
| C1 | AMFI ARN for the mutual-fund disclaimer (A2, regulatory) | Business |
| C2 | Legal pages and verified office/contact details | Business |
| C3 | Image licence for the About photo (N9) | Business |
| C4 | Decide about the eight extra Netlify sites (R4, N10) | Netlify owner |
| R1 | Review and merge the fixes of section 3; enable branch protection (N12) | Repository owner |

## 7. After AWS access is provided tomorrow

Follow `backend-mysql/docs/GO_LIVE_PRODUCTION.md`. In short, each step needing your approval at
the time:

1. **Before anything:** merge the section 3 fixes (so the server clones them); run the
   `backend-release` workflow for that commit; record its run ID and `.sha256`; record the
   currently published Netlify deploy ID (rollback target); run the baseline
   `verify-production.sh` against Render (expect all passed).
2. **G1 AWS resources:** Ubuntu 24.04 EC2 (IMDSv2, encrypted gp3, termination protection), IAM
   role (SSM core, CloudWatch agent, `GetSecretValue` on the runtime secret only), Elastic IP,
   security group 80/443 only, Secrets Manager entries, SNS topic with a confirmed subscription.
3. **G2 DNS:** `A <api-domain> → <eip>`, TTL 300; check with `dig` from two resolvers.
4. **G3/G4 TiDB:** add the Elastic IP to the access list (keep Render's); create the runtime
   account with `deploy/aws/sql/app-grants.sql` and the migration account; passwords straight
   into Secrets Manager (no spaces, quotes, `$`, `#` or backslashes); record backup, retention
   and PITR settings.
5. **Server:** `setup-server.sh <api-domain> <email>`; edit `/etc/fa-api/config.env`;
   `sudo snap install aws-cli --classic`; `render-secrets.sh fa-api/prod/runtime`.
6. **Release:** `deploy-release.sh <sha> fa-api-<sha>.tar.gz` (exit 3 expected);
   `run-migrations.sh status` (read-only). If `20261207000001` is pending: **G5** with the
   read-only checks and a confirmed backup.
7. **G6 start, zero traffic:** `deploy-release.sh … --migrations-applied` → `DEPLOYED <sha>`;
   `verify-production.sh --api https://<api-domain> --ip <eip>` → all passed; one admin login;
   CloudWatch agent and alarms with a test notification; soak (proposed 24 h).
8. **G8 cutover:** Netlify `VITE_API_URL=https://<api-domain>`, redeploy;
   `verify-production.sh --api https://<api-domain> --frontend https://advisor-group-company.netlify.app --ip <eip>`;
   one approved test enquiry; update staff `FA_API_URL`; watch 60 minutes. Rollback: publish the
   recorded Netlify deploy (about one minute).
9. **Afterwards:** keep Render for the AWS-17 period; restore drill; **G9** retire Render and
   rotate the broad credential; follow-up change for the frontend CSP default and the
   `PROXY_DIAGNOSTICS` removal.

## 8. Not done in this audit

* No load or penetration test against a deployed environment (none exists on AWS yet).
* No test on a real EC2 instance, real TiDB Cloud cluster or real CloudWatch (no access, by
  instruction).
* External links and the Google Maps embed could not be fetched from this environment (N10).
