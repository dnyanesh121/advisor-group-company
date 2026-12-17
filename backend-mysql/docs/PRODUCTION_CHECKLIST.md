# Production deployment checklist (AWS EC2 + Amazon RDS for MySQL 8.4 + Netlify)

Direct production deployment, no staging instance (AWS-12 closed). Run it in the order and with
the approval gates of [`GO_LIVE_PRODUCTION.md`](GO_LIVE_PRODUCTION.md); this list is the summary.

`[x]` = done and verified in this repository (local tests or a local rehearsal).
`[ ]` = pending: needs a decision, an AWS/Netlify action, or a production check that this
project was not allowed to perform. Owner column: **Biz** = business owner, **AWS** = AWS account
owner/operator, **Dev** = developer.

## A. Code and repository

- [x] Backend tests: 622/622 pass, coverage 100 % (gate 80 %) on MySQL 8.0 — Dev
- [x] Backend CI on MySQL 8.0 **and 8.4** (branch `ci/mysql-84-matrix`, GitHub Actions run 49799081212: 627/627 on each, 100 % coverage); merge pending — Dev
- [x] Fresh-database rehearsal on MySQL 8.4.13 with TLS required (2026-12-17): `db-users.sql`, `run-migrations.sh` status/refusals/initialisation, `app-grants.sql` after the migrations, `check:config --db` (TLSv1.3, name verified), application account refused DDL, `admin:create`, `/health`, admin login — Dev
- [x] Amazon RDS CA bundle in the repository with its SHA-256, checked in CI (`update-rds-ca-bundle.sh --check`, unit tests) and installed by `setup-server.sh` — Dev
- [x] Frontend: 44/44 tests, lint 0 errors (5 old unused-variable warnings), production build OK — Dev
- [x] `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities (backend and frontend) — Dev
- [x] Secret scan (gitleaks): no findings in the working tree or Git history — Dev
- [x] API security headers: strict CSP, `X-Frame-Options: DENY`, HSTS, nosniff, no `X-Powered-By` — Dev
- [x] Login lockout no longer lets anyone lock an admin out from anywhere (per-source lock + higher account-wide limit) — Dev
- [x] ARN placeholder removed from the site; configurable and validated — Dev
- [x] `check:config` pre-flight (no secrets printed; TLS reported) — Dev
- [x] Least-privilege application grants written and verified locally with every API flow (`deploy/aws/sql/app-grants.sql`) — Dev
- [x] Deployment files: nginx, systemd, scripts, CloudWatch, logrotate (validated with `nginx -t`, `systemd-analyze verify`, shellcheck, rsyslog, logrotate, full deploy/rollback rehearsal) — Dev
- [x] CI: deployment-config workflow; release-artifact workflow (CI + secret scan must pass) — Dev
- [x] Changes reviewed and merged by the owner: PR #8, merge commit `da37269` on `main` (2026-12-12); Render auto-deployed it — Dev
- [x] Read-only production verifier `deploy/aws/scripts/verify-production.sh` (23/23 checks pass against the current Render API and Netlify site, 2026-12-12) — Dev
- [ ] Branch protection on `main` (required CI checks, reviews): **not enabled** (GitHub API, 2026-12-12). `backend-release` still refuses a commit without green CI and secret scan — Dev/Biz
- [x] FAQ answers on the service pages written (no placeholder text left in `frontend/src`) — Dev
- [ ] Legal pages and verified office/contact details: owner to supply; not published unverified — **Biz** content
- [ ] Real AMFI ARN in `frontend/src/config/regulatory.js` (A2, regulatory) — **Biz**

## B. Decisions (see DEPLOYMENT_AWS.md section 12)

- [ ] AWS-0 account, AWS-1 region, AWS-2 instance type, AWS-3 API domain — Biz/AWS
- [ ] AWS-4 TLS termination (proposed nginx + Let's Encrypt, `TRUST_PROXY=1`) — AWS
- [ ] AWS-5 operator access (proposed Session Manager, no SSH) — AWS
- [ ] AWS-6 who deploys; AWS-9 incident roles; AWS-10 alert recipients and retention — Biz
- [ ] AWS-7 backup RPO/RTO; AWS-11 secret rotation; AWS-13 session revocation — Biz/AWS
- [x] AWS-15 database platform: new Amazon RDS for MySQL 8.4, initialised from the migrations; no TiDB data migrated (owner, 2026-12-17; attach the written approval) — Biz
- [ ] NET-1 VPC layout; DB-2 RDS class, Multi-AZ, storage, backup retention, log export (billable) — Biz/AWS
- [ ] DB-3 first super-admin (name, e-mail), present at the Session Manager session — Biz
- [ ] AWS-17 Render retirement date — Biz
- [x] AWS-12 staging: closed, direct production deployment (GO_LIVE_PRODUCTION.md section 0) — Biz
- [x] A4 20-failure account lock: approved by the owner (2026-12-12) — Biz
- [ ] A1 deactivated-admin enquiries; A5 data retention — Biz
- [ ] E4 production origins (custom domain?); E7/E10 SMS — Biz
- [ ] S1 old MongoDB Atlas database user confirmed deleted — Biz

## C. Amazon RDS (nothing exists yet)

- [ ] VPC with 2 private subnets in 2 AZs; DB subnet group `fa-db-private`; security group `sg-rds` (3306 from `sg-fa-api` only) — AWS
- [ ] Parameter group `fa-mysql84` (`require_secure_transport=1`, utf8mb4 / `utf8mb4_0900_ai_ci`, UTC, slow query log) — AWS
- [ ] RDS for MySQL 8.4: not publicly accessible, encrypted, deletion protection, automated backups + point-in-time restore, CA `rds-ca-rsa2048-g1`, master password managed by RDS, log export — AWS
- [ ] `db-users.sql` run as the RDS master over TLS; both passwords stored in Secrets Manager only — AWS
- [ ] TLS test from the instance: `openssl s_client … -verify_hostname` returns 0, `check:config --db` reports TLS (DEPLOYMENT_AWS.md 4.1) — AWS
- [ ] Manual snapshot `pre-init-<sha>`; `run-migrations.sh apply` initialised the database (4 applied, none pending); `app-grants.sql` applied — AWS
- [ ] First super_admin created with `admin:create` (DB-3) — AWS/Biz
- [ ] RDS event notifications and RDS alarms to the alert recipients — AWS
- [ ] Restore drill done once; time recorded (BACKUP_RESTORE.md section 6) — AWS

## D. AWS (nothing exists yet)

- [ ] IAM role `fa-api-ec2` (SSM core, CloudWatch agent, GetSecretValue on the runtime secret only) — AWS
- [ ] Secrets `fa-api/prod/runtime` (and `fa-api/prod/migration` if AWS-11 allows) — AWS
- [ ] Security group: 443 + 80 in; no 22 (or named IPs); never 5000 — AWS
- [ ] EC2 Ubuntu 24.04, encrypted gp3 volume, IMDSv2 required, Elastic IP, auto-recovery alarm — AWS
- [ ] DNS `A` record `<api-domain>` → Elastic IP — AWS
- [ ] Log groups with retention; SNS topic; alarms from `deploy/aws/cloudwatch/alarms.md`; test notification received — AWS
- [ ] Route 53 health check on `/health` — AWS
- [ ] AWS Budgets alert — AWS
- [ ] Release-transfer S3 bucket (Block Public Access, ACLs disabled, SSE-S3, TLS-only policy, 7-day expiry) and the operator's `releases/*` permission (`RELEASE_TRANSFER.md` section 2); no S3 permission on the instance role — AWS

## E. Server

- [ ] `setup-server.sh` run; `certbot renew --dry-run` succeeded — AWS
- [ ] `/etc/fa-api/config.env` filled (`DB_HOST` = RDS endpoint, origins); `/opt/fa-api/ca/rds-ca-bundle.pem` installed; `secrets.env` rendered (0600) — AWS
- [ ] CloudWatch agent: `setup-cloudwatch-agent.sh` run after the API started; `--check` all `PASS` (`cwagent` in `adm`, running agent has `adm`, the three log files readable); the three log groups receive events — AWS
- [ ] Release moved through S3 and both checksums `OK` (`RELEASE_TRANSFER.md` steps 1–6); release files removed from the instance, the bucket and the workstation afterwards (step 7) — AWS
- [ ] `check:config -- --db` shows no `WARN` and a TLS version — AWS
- [ ] Release deployed with `deploy-release.sh` (exit 0) — AWS
- [ ] `verify-production.sh --api https://<api-domain> --ip <eip>`: all checks passed, before the cutover (zero-traffic validation) — AWS
- [ ] Verification table in DEPLOYMENT_AWS.md section 10 all as expected — AWS
- [ ] Rate-limit check from two networks (6th request `429`, other network `201`) — AWS
- [x] Deploy, automatic rollback and `rollback-release.sh` rehearsed in a local Ubuntu 24.04 systemd container (2026-12-12) — Dev
- [ ] Netlify rollback target recorded (ID of the published deploy before the cutover) — Dev

## F. Cutover (approved change, separate from the steps above)

- [ ] Manual RDS snapshot taken just before — AWS
- [ ] Netlify `VITE_API_URL` = `https://<api-domain>`; redeployed; `verify-production.sh --frontend` confirms CSP and bundle — Dev
- [ ] Staff CSV export helper: `FA_API_URL` updated (STAFF_CSV_EXPORT.md) — Dev
- [ ] Test enquiry from the live site reaches AWS (journal `enquiry received`) — Dev
- [ ] Render kept running for the agreed window (AWS-17); then retired and its TiDB credentials revoked; TiDB Cloud kept or deleted by separate decision — Biz
- [ ] After AWS proxy verification: remove `PROXY_DIAGNOSTICS` code (A6) — Dev
