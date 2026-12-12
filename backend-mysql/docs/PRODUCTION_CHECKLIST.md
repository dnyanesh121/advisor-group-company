# Production deployment checklist (AWS EC2 + TiDB Cloud + Netlify)

`[x]` = done and verified in this repository (local tests or a local rehearsal).
`[ ]` = pending: needs a decision, an AWS/TiDB/Netlify action, or a production check that this
project was not allowed to perform. Owner column: **Biz** = business owner, **AWS** = AWS account
owner/operator, **Dev** = developer, **DB** = TiDB Cloud owner.

## A. Code and repository

- [x] Backend tests: 622/622 pass, coverage 100 % (gate 80 %) on MySQL 8.0 — Dev
- [x] Same suite on a disposable TiDB v8.5.3: new lockout/deactivation tests pass; 12 known TiDB-difference failures, identical on the base commit — Dev
- [x] Frontend: 34/34 tests, lint 0 errors (7 old unused-variable warnings), production build OK — Dev
- [x] `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities (backend and frontend) — Dev
- [x] Secret scan (gitleaks): no findings in the working tree or Git history — Dev
- [x] API security headers: strict CSP, `X-Frame-Options: DENY`, HSTS, nosniff, no `X-Powered-By` — Dev
- [x] Login lockout no longer lets anyone lock an admin out from anywhere (per-source lock + higher account-wide limit) — Dev
- [x] ARN placeholder removed from the site; configurable and validated — Dev
- [x] `check:config` pre-flight (no secrets printed; TLS reported) — Dev
- [x] Least-privilege application grants written and verified locally with every API flow (`deploy/aws/sql/app-grants.sql`) — Dev
- [x] Deployment files: nginx, systemd, scripts, CloudWatch, logrotate (validated with `nginx -t`, `systemd-analyze verify`, shellcheck, rsyslog, logrotate, full deploy/rollback rehearsal) — Dev
- [x] CI: deployment-config workflow; release-artifact workflow (CI + secret scan must pass) — Dev
- [ ] These changes reviewed, committed and merged by you (this project did not commit) — Dev
- [ ] Branch protection on `main` (required CI checks, reviews) — Dev/Biz
- [ ] FAQ answers on the service pages are still "Lorem ipsum" placeholder text — **Biz** content
- [ ] Real AMFI ARN in `frontend/src/config/regulatory.js` (A2, regulatory) — **Biz**

## B. Decisions (see DEPLOYMENT_AWS.md section 12)

- [ ] AWS-0 account, AWS-1 region, AWS-2 instance type, AWS-3 API domain — Biz/AWS
- [ ] AWS-4 TLS termination (proposed nginx + Let's Encrypt, `TRUST_PROXY=1`) — AWS
- [ ] AWS-5 operator access (proposed Session Manager, no SSH) — AWS
- [ ] AWS-6 who deploys; AWS-9 incident roles; AWS-10 alert recipients and retention — Biz
- [ ] AWS-7 backup RPO/RTO; AWS-11 secret rotation; AWS-12 staging; AWS-13 session revocation — Biz/AWS
- [ ] AWS-16 TiDB access (IP list or PrivateLink); AWS-17 Render retirement date — Biz/DB
- [ ] A1 deactivated-admin enquiries; A4 approve 20-failure account lock; A5 data retention — Biz
- [ ] E4 production origins (custom domain?); E7/E10 SMS — Biz
- [ ] S1 old MongoDB Atlas database user confirmed deleted — Biz

## C. TiDB Cloud (no changes made by this project)

- [ ] Application account (`REQUIRE SSL`, table-level grants from `deploy/aws/sql/app-grants.sql`) and migration account created (DEPLOYMENT_AWS.md 4.2) — DB
- [ ] Render switched to the application account; broad credential retired and rotated (DB-1) — DB
- [ ] Elastic IP in the IP access list (or PrivateLink) — DB
- [ ] Automatic backups and retention confirmed; point-in-time recovery if available — DB
- [ ] Restore drill done once; time recorded (BACKUP_RESTORE.md section 6) — DB
- [ ] `migrate:status` on production shows all 4 migrations applied, none pending — DB
- [ ] Read-only checks in `database/TIDB-PRODUCTION.md` section 4 done — DB
- [ ] Alert e-mails enabled in the TiDB Cloud console — DB

## D. AWS (nothing exists yet)

- [ ] IAM role `fa-api-ec2` (SSM core, CloudWatch agent, GetSecretValue on the runtime secret only) — AWS
- [ ] Secrets `fa-api/prod/runtime` (and `fa-api/prod/migration` if AWS-11 allows) — AWS
- [ ] Security group: 443 + 80 in; no 22 (or named IPs); never 5000 — AWS
- [ ] EC2 Ubuntu 24.04, encrypted gp3 volume, IMDSv2 required, Elastic IP, auto-recovery alarm — AWS
- [ ] DNS `A` record `<api-domain>` → Elastic IP — AWS
- [ ] Log groups with retention; SNS topic; alarms from `deploy/aws/cloudwatch/alarms.md`; test notification received — AWS
- [ ] Route 53 health check on `/health` — AWS
- [ ] AWS Budgets alert — AWS

## E. Server

- [ ] `setup-server.sh` run; `certbot renew --dry-run` succeeded — AWS
- [ ] `/etc/fa-api/config.env` filled (`DB_HOST`, `DB_PORT`, origins); `secrets.env` rendered (0600) — AWS
- [ ] CloudWatch agent installed and shipping `app.log` and nginx logs — AWS
- [ ] `check:config -- --db` shows no `WARN` and a TLS version — AWS
- [ ] Release deployed with `deploy-release.sh` (exit 0) — AWS
- [ ] Verification table in DEPLOYMENT_AWS.md section 10 all as expected — AWS
- [ ] Rate-limit check from two networks (6th request `429`, other network `201`) — AWS
- [ ] Rollback rehearsed once on staging or before cutover (`rollback-release.sh`) — AWS

## F. Cutover (approved change, separate from the steps above)

- [ ] Manual TiDB backup taken just before — DB
- [ ] Netlify `VITE_API_URL` = `https://<api-domain>`; redeployed; bundle and `_headers` contain the new URL — Dev
- [ ] Test enquiry from the live site reaches AWS (journal `enquiry received`) — Dev
- [ ] Render kept running for the agreed window (AWS-17); then retired and its credentials revoked — Biz
- [ ] After AWS proxy verification: remove `PROXY_DIAGNOSTICS` code (A6) — Dev
