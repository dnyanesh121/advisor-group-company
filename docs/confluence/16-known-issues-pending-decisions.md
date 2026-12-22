# 16. Known Issues and Pending Decisions

| | |
|---|---|
| Documented commit | `3353a37`; status column updated for the AWS-readiness changes of 2026-12-12, the Amazon RDS decision of 2026-12-17 and `main` at `45548bb` and `c72d012` (2026-12-19); repository settings and I17 rechecked on `main` at `4ccc94f` (2026-12-22) |
| Sources | Readiness audit findings, `backend-mysql/docs/DEPLOYMENT_AWS.md` §12 (decision register), `backend-mysql/docs/GO_LIVE_PRODUCTION.md`, source inspection |

Legend: **Owner** = who must act or decide. Nothing on this page has been changed in production.

## 16.1 Application issues and decisions

| ID | Item | Impact | Recommendation | Owner |
|---|---|---|---|---|
| **A1** | Deactivating an admin user does **not** unassign the enquiries assigned to them | Open enquiries can remain assigned to someone who can no longer act on them | **Partly addressed:** the `user.deactivated` audit row now records `openAssignedEnquiries` (non-deleted, non-terminal enquiries still assigned), and `GET /enquiries?assignedTo=<id>` lists them. Still to decide: auto-unassign on deactivation, or keep the manual reassignment | Business owner |
| **A2** | AMFI ARN for the mutual-fund disclaimer | **Placeholder removed:** the site no longer shows `ARN-[XXXX]`; it shows the AMFI-registered statement without a number until `AMFI_ARN` in `frontend/src/config/regulatory.js` is set (only `ARN-<digits>` is accepted; a test blocks bracket placeholders). **Regulatory blocker:** the business must supply the real ARN and confirm the wording | Business owner |
| **A3** | API CSP | **Fixed:** exact policy `default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'` plus `X-Frame-Options: DENY` | – | Development |
| **A4** | Lockout denial of service | **Fixed:** 5 failures lock an account only for the source IP; 20 failures from all sources lock it everywhere for 15 min. The value 20 was approved by the owner on 2026-12-12 | Closed |
| **A5** | No data-retention or anonymisation policy or job (enquiries, notes, audit logs, login attempts, revoked sessions) | Data kept indefinitely | Business and legal decision on retention periods; then implement | Business owner |
| **A6** | Temporary `proxyDiagnostics` middleware and `PROXY_DIAGNOSTICS` variable | Extra code path (off by default); `check:config` now warns if it is on | Remove once AWS (`TRUST_PROXY=1`) is live and the rate-limit check from two networks has passed | Development |
| **A7** | SMS acknowledgement is disabled in code (`sendingEnabled: false`) | No SMS is sent; outbox rows are recorded `skipped/sms_disabled`; manual retry returns 409 `SMS_DISABLED` | Decide whether to enable (decisions E7/E10: key, test number, cost). Enabling needs a code change and release | Business owner |
| **A8** | 16 kB public body limit marked "provisional" in the code comments | None known | Confirm as final | Business / development |
| **A9** | Status transitions are not restricted (terminal statuses can be changed again) | Possible by design; all changes audited | Confirm the intended behaviour | Business owner |
| **A10** | `listActive()` in `src/modules/businesses/repository.js` is not used by the application | Used only by an integration test (`tests/integration/schema.test.js`) | Keep (it tests the reference data) or remove together with that test | Development |
| **A11** | oxlint warnings in the frontend | **Resolved:** 0 warnings on `main` `45548bb` (`npm run lint`) | – | Closed |
| **A12** | Moderate-severity `npm audit` findings in backend **development** dependencies | **Resolved:** the 18 findings came from old `glob` / `minimatch` copies inside Jest 30.5.2 (the latest Jest). `backend-mysql/package.json` now forces the fixed versions with npm `overrides` (`glob` ^15.0.9, `minimatch` ^11.0.21); `npm audit` reports 0 for all dependencies. Production dependencies are unchanged (identical lockfile entries); the full suite and its coverage are unchanged | Remove the two `overrides` once a Jest release depends on fixed versions itself (check when Dependabot proposes a Jest update) | Development |
| **A13** | No admin web interface | Staff use the API and the PowerShell export script | Product decision | Business owner |
| **A14** | Business named "Group of Companies" exists in reference data but is not offered in the website drop-down | Enquiries can be classified to it only by staff | Confirm intended | Business owner |
| **A15** | The FAQ answers on the service pages were "Lorem ipsum" placeholder text (`frontend/src/js/Faqdata.js`) | **Resolved:** no placeholder text left in `frontend/src` (see the decision register) | Business owner to review the wording before go-live | Business owner |

## 16.2 Infrastructure and operations

| ID | Item | Status | Owner |
|---|---|---|---|
| **I1** | `TRUST_PROXY` must match the proxy chain. Planned AWS: `1` with nginx `X-Forwarded-For $remote_addr`. Current Render value unknown; do not change it without measurement | Pending | Development / operator |
| **I2** | Database network path: RDS in private subnets, `sg-rds` allows 3306 from the API instance only (NET-1) | Prepared; AWS not provisioned | Owner / operator |
| **I3** | RDS backup retention, point-in-time restore and a tested restore (RPO/RTO, AWS-7) | Procedure prepared (`BACKUP_RESTORE.md`); not done | Owner / operator |
| **I4** | An old MongoDB credential exists in Git history (legacy `backend/.env`). The Atlas cluster is deleted; confirm the database user is also deleted (decision S1). History rewrite is optional (P5). The gitleaks history scan stays report-only until then | Pending | Owner |
| **I5** | Fresh RDS initialisation: 4 migrations (schema + reference data), `app-grants.sql`, first super-admin. TiDB checks no longer needed (test data, not migrated) | Rehearsed on MySQL 8.4.13 (2026-12-17); not run on AWS | Operator |
| **I6** | Monitoring and alerting (CloudWatch, external health check) | Not configured | Operator |
| **I7** | AWS decisions AWS-1 … AWS-13 (page 14) | Open | Owner |
| **I8** | Branch protection and required status checks on `main` | **Done** (checked 2026-12-22): `main` is protected and requires the checks `required checks passed` (`ci-gate`) and `gitleaks (current tree, blocking)`; force pushes and branch deletion are blocked. Required approving reviews: 0, Code Owner review not required and administrators not included, by the owner's decision. Branches need not be up to date before merging | Closed |
| **I9** | Render and Netlify settings (environment variables, build settings) are not version-controlled | Cannot be audited from the repository | Owner |
| **I10** | Rate limits use in-memory storage: the API must run as exactly one process. Limits reset on restart | Accepted design; revisit if scaling out | Development |
| **I11** | Single EC2 instance: a release restart gives a few seconds of 502 | Accepted for planned setup | Owner |
| **I12** | Emergency revocation of all admin sessions (AWS-13) | **Tool ready:** `npm run sessions:revoke-all` (dry run by default; ends every session only with `--confirm-revoke-all-sessions=<database name>`, in one transaction, with one audit row), tested on MySQL. Still open: the owner's procedure, i.e. who may run it, when, and who is told (AWS-13) | Owner (procedure) |
| **I13** | gitleaks' default rules do not detect the old `backend/.env` (`MONGO_URI`) in history; a clean scan does not close I4 | Known scanner gap | Owner |
| **I14** | Least-privilege RDS accounts (`deploy/aws/sql/db-users.sql` + `app-grants.sql`); the RDS master never used by the app (DB-1). The TiDB credentials Render uses are rotated or removed at Render retirement | Prepared; not created | Owner |
| **I15** | AWS deployment files prepared and rehearsed locally only; never run on a real EC2 instance | Direct production: zero-traffic validation on the production instance before the Netlify switch (`GO_LIVE_PRODUCTION.md`) | Operator |
| **I16** | Repository security settings | **Done** (checked 2026-12-22): private vulnerability reporting, secret scanning, push protection and Dependabot security updates are on (security updates require Dependabot alerts). The alert lists themselves cannot be read from the development session | Closed |
| **I17** | Render cold start | **Explained 2026-12-22:** the owner confirmed the Render service is on the **Free** plan, which suspends the service after about 15 minutes without traffic; the first request then takes 11–13 s (measured 2026-12-19 and 2026-12-22), later requests 0.3–0.5 s. Mitigated in the website by PR #28 (enquiry forms wait up to 60 s, show a "Still sending…" notice after 8 s, never retry automatically and keep the entered details on any error). Render is not upgraded: AWS replaces it (owner decision). Accepted until the AWS cutover | Owner |

## 16.3 Documentation inconsistencies

| ID | Item | Recommendation |
|---|---|---|
| **D1** | Database platform | **Superseded 2026-12-17:** the owner chose a new Amazon RDS for MySQL 8.4 database (AWS-15); deployment docs updated; table-level grants in `deploy/aws/sql/app-grants.sql` still apply. `DATABASE-DESIGN.md` and the overview pages 01–06 still describe TiDB as the current database (true until the cutover) |
| **D2** | Keep-alive described as Node's default | **Resolved:** guide states 65 s / 66 s |
| **D3** | 3 migrations expected instead of 4 | **Resolved** in `DEPLOYMENT_AWS.md` and `LOCAL_DEVELOPMENT.md` |
| **D4** | Form 2 example with an empty email | **Resolved:** valid email in the example; the empty-email `400` is listed as an expected rejection |

## 16.4 Decision register (summary)

| ID | Decision | Needed before |
|---|---|---|
| S1 | Old MongoDB database user confirmed deleted | Go-live (first) |
| E3 / AWS-4 | Proxy chain and TLS termination → `TRUST_PROXY` | AWS provisioning |
| E4 | Production `CORS_PUBLIC_ORIGINS` (Netlify origin, any custom domain) | AWS go-live |
| E7 / E10 | Enable SMS or go live without it | Go-live |
| AWS-1/2/3/5/6 | Region, instance, domain, access, delivery | Provisioning |
| AWS-7 | RDS backup retention, RPO, RTO, restore drill | Go-live |
| NET-1 / DB-2 / DB-3 | VPC layout; RDS class, Multi-AZ, storage, retention; first super-admin | Provisioning / go-live |
| AWS-9/10 | Incident contacts, log retention, alarm recipients | Go-live |
| AWS-11 | Secret rotation process | Go-live |
| AWS-12 | Staging environment: **closed, none** (direct production) | – |
| AWS-13 | Emergency session revocation | Go-live |
| AWS-14 | Node 24 / newer database version verification | Later |
| AWS-15 | Database: **decided 2026-12-17**, new Amazon RDS for MySQL 8.4, no TiDB data migrated | – |
| AWS-16 | TiDB access path for EC2: **obsolete** (AWS-15) | – |
| AWS-17 | Render retirement date | Cutover |
| DB-1 | Least-privilege RDS accounts in place; TiDB credentials used by Render retired | Go-live |
| A15 | Real FAQ content: **done** (all 30 answers written, general information only) | – |
| A1, A2, A5, A9, A13, A14 | Business decisions above | Before or soon after go-live |
| Merge | Merge `fix/app-level-blockers` (`3353a37`) into `main` | **Done** (`main` contains it; the AWS hardening was merged as `45548bb`) |
| I8 / I16 | Branch protection with the required checks; private vulnerability reporting; Dependabot alerts | **Done** (2026-12-22) |
