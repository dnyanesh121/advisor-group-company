# Go-live runbook: direct production deployment on AWS EC2

**Status: Prepared, not executed.** Nothing in this runbook has been run against AWS, DNS,
Amazon RDS, TiDB Cloud, Netlify or Render. Each step marked **GATE** needs the owner's
explicit approval at the time it is run; approval of one gate does not cover the next.

Target: EC2 (Ubuntu 24.04) · Node.js 22 · nginx + Let's Encrypt · systemd · AWS Secrets
Manager · CloudWatch · a **new, empty Amazon RDS for MySQL 8.4** database initialised from the
migrations (no TiDB data is migrated, decision AWS-15) · the **existing** Netlify site (the move
to S3 + CloudFront is a separate change).

Background and reference material: [`DEPLOYMENT_AWS.md`](DEPLOYMENT_AWS.md) (architecture,
resources, configuration), [`ROLLBACK_RUNBOOK.md`](ROLLBACK_RUNBOOK.md),
[`BACKUP_RESTORE.md`](BACKUP_RESTORE.md),
[`PRODUCTION_CHECKLIST.md`](PRODUCTION_CHECKLIST.md). Commands run in a Session Manager shell on
the instance unless marked *(any machine)*. `<api-domain>`, `<eip>`, `<sha>` are placeholders.

---

## 0. Why there is no staging environment

The owner asked for a direct production deployment. No technical requirement makes a separate
staging environment necessary, because the risks a staging rehearsal would catch are covered
as follows:

| Risk a staging rehearsal would catch | How it is covered instead |
|---|---|
| Scripts, unit file, nginx, logrotate do not work on a real Ubuntu host | Full rehearsal in a disposable Ubuntu 24.04 **systemd** container: deploy, migration gate, automatic rollback of a broken release, manual rollback, checksum refusal, graceful stop (Verified 2026-12-12). Fresh-database rehearsal against MySQL 8.4.13 with TLS required: accounts, `run-migrations.sh` (status, refusals, initialisation), grants, `check:config --db`, first admin, `/health`, admin login (Verified 2026-12-17). CI runs shellcheck, the RDS CA bundle check, `nginx -t` and `systemd-analyze verify` on every change under `deploy/`, and the full backend suite on MySQL 8.0 and 8.4. |
| The new server misbehaves with real configuration | **Zero-traffic validation** (phase F): the production instance runs on its own new host name, which no visitor uses until the Netlify switch. Every check, including the database connection with the production accounts, runs there first. |
| The cutover breaks the website | Render keeps running unchanged on its TiDB test database. Rollback is Netlify **Publish deploy** of the previous build: no rebuild, about one minute. Render and EC2 do **not** share a database: enquiries received by EC2 stay in RDS, and enquiries received by Render after a rollback land in the TiDB test database and must be re-entered in RDS (phase G). |
| A migration damages data | The RDS database is new and empty: the 4 migrations create the schema and the reference data in one batch, after a manual snapshot of the empty instance. `run-migrations.sh` refuses to initialise without the typed word `initialise`. A failed first run is recovered by restoring that snapshot (gate G5). |

A staging environment **would** become necessary if any of these change: TLS moves to a load
balancer (changes `TRUST_PROXY` and the forwarding chain, decision AWS-4); or a release adds a
migration that is not backwards compatible with the running code.

---

## 1. Approval gates

| Gate | What it changes | Billable | Reversible by |
|---|---|---|---|
| **G1** | Create AWS resources (VPC and subnets, security groups, RDS instance and parameter group, EC2 instance, Elastic IP, role, secrets, log groups, alarms, SNS) | yes | terminating / deleting them (RDS: turn off deletion protection first) |
| **G2** | Create the DNS record `<api-domain>` → `<eip>` | no | deleting the record |
| **G3** | RDS: create the database and the two least-privilege accounts (`db-users.sql`) | no | dropping the accounts |
| **G4** | Store the account passwords in Secrets Manager | yes (small) | deleting the secret |
| **G5** | Initialise the fresh RDS database: the 4 migrations (schema + reference data), then `app-grants.sql` | no | restore the snapshot of the empty instance |
| **G6** | Start the API on EC2 (connects to the production database; no visitor traffic yet) | — | `systemctl stop fa-api` |
| **G7** | Create the first super_admin (required: the new database has none) | no | deactivate the account |
| **G8** | Netlify cutover: `VITE_API_URL` → `https://<api-domain>` and redeploy | no | Publish the previous Netlify deploy |
| **G9** | Retire Render (after the period of decision AWS-17); rotate or remove the TiDB credentials it used; TiDB Cloud kept or deleted by separate decision | — | only while Render is suspended, not deleted |

---

## 2. Blocking inputs (must exist before phase B)

These are owner decisions or external facts. This project cannot supply them.

| ID | Needed | Used in |
|---|---|---|
| AWS-0, AWS-1, AWS-2 | AWS account (owner, billing, root MFA), region, instance type | B |
| NET-1, DB-2 | VPC layout; RDS instance class, Multi-AZ, storage, backup retention, log export | B |
| AWS-3 | API host name `<api-domain>` and who manages its DNS zone | C |
| AWS-5, AWS-6 | Who has Session Manager access; who may deploy | B, E |
| AWS-7 | RPO/RTO; RDS backup retention and point-in-time restore; restore-drill interval | B, D |
| AWS-9, AWS-10 | Incident contacts; alarm recipients (SNS e-mail); log retention | B, F |
| AWS-11 | Secret rotation policy | D |

| AWS-17 | How long Render stays available after the cutover (proposal: at least 7 days) | G, H |
| DB-1 | Least-privilege RDS accounts (never the master for the app); TiDB credentials used by Render rotated or removed at retirement | D, H |
| DB-3 | The first super-admin (name, e-mail), present at the phase F session | F |
| E4 | Website origins for `CORS_PUBLIC_ORIGINS` (today: `https://advisor-group-company.netlify.app`) | E |
| S1 | Confirmation that the old exposed MongoDB Atlas user is deleted | before G8 |

---

## 3. Phase A: prepare (no production change)

1. **Release.** Choose the commit. It must contain this runbook and
   `deploy/aws/scripts/verify-production.sh`; every commit on `main` since PR #14 (`45548bb`)
   does. Render auto-deploys `main`, so the release commit is normally the one Render runs.
   Re-run the baseline (step 2) after choosing it. Run GitHub → Actions → **backend-release** → Run workflow with the
   full 40-character SHA. It refuses unless `backend-mysql-ci` and `secret-scan` passed for that
   commit. Record the run ID and the contents of `fa-api-<sha>.tar.gz.sha256` (also printed in the
   run log). Each build of the same commit has a **different** checksum, because the archive
   carries the build time; always check against the `.sha256` of the same run.
2. **Baseline** *(any machine)*: the current production must pass before anything changes.

   ```bash
   deploy/aws/scripts/verify-production.sh --api https://advisor-group-mysql-api.onrender.com \
     --frontend https://advisor-group-company.netlify.app
   ```

   Expected: `RESULT: all checks passed` (last run 2026-12-12 against Render: 23/23 passed).
3. **Rollback target.** In Netlify → Deploys, write down the ID and time of the published
   production deploy. This is the build that phase G rollback republishes.
4. **Announce** the cutover window to staff. Staff who use the CSV export helper will need the
   new URL (phase G step 6).

---

## 4. Phase B: AWS resources (GATE G1)

As specified in `DEPLOYMENT_AWS.md` sections 2 and 3:

* EC2 Ubuntu 24.04 LTS (architecture per AWS-2), IMDSv2 required, encrypted gp3 root volume,
  termination protection on.
* IAM instance role: `AmazonSSMManagedInstanceCore`, `CloudWatchAgentServerPolicy`, and
  `secretsmanager:GetSecretValue` on the runtime secret only (the migration secret only if AWS-11
  allows).
* Elastic IP attached to the instance.
* Security group `sg-fa-api`: inbound 80 and 443 from anywhere; **no 22** (Session Manager);
  nothing else. Outbound 443 and 3306 to `sg-rds`.
* VPC per NET-1: 2 public subnets (EC2) and 2 private subnets (RDS) in 2 availability zones;
  DB subnet group of the private subnets; security group `sg-rds` with inbound 3306 from
  `sg-fa-api` only.
* RDS for MySQL **8.4** per DB-2 and `DEPLOYMENT_AWS.md` section 2 rows 18–22: parameter group
  `fa-mysql84` (`require_secure_transport=1`), not publicly accessible, encrypted, deletion
  protection, automated backups with point-in-time restore, certificate authority
  `rds-ca-rsa2048-g1`, master password managed by RDS in Secrets Manager, error and slow-query
  log export. Record the endpoint name for `DB_HOST`.
* Secrets Manager: `fa-api/prod/runtime` (and `fa-api/prod/migration`), values added in phase D.
* SNS topic for alarms with a **confirmed** e-mail subscription.
* S3 bucket for the release transfer and the operator's permission to use it
  ([`RELEASE_TRANSFER.md`](RELEASE_TRANSFER.md) section 2). The instance role gets no S3 access.

Check: the instance shows as *Online* in Systems Manager → Fleet Manager; a Session Manager shell
opens; the RDS instance is *Available*, shows **Publicly accessible: No**, engine version 8.4.x
and the `fa-mysql84` parameter group *in-sync*.

## 5. Phase C: DNS (GATE G2)

Create `A <api-domain> → <eip>` with TTL 300 (and no `AAAA` unless IPv6 is configured).

Check *(any machine)*: `dig +short <api-domain>` returns `<eip>` from two different resolvers
(for example `@1.1.1.1` and `@8.8.8.8`). Certificate issuance in phase E needs this.

No visitor uses this name yet, so creating it changes nothing for the live website.

## 6. Phase D: database accounts and backup readiness (GATES G3, G4)

1. **Accounts (G3).** As the RDS master (password from the RDS-managed secret), over TLS, run
   [`deploy/aws/sql/db-users.sql`](../../deploy/aws/sql/db-users.sql) with the placeholders
   replaced. Connect from the instance once phase E step 1 has installed the CA bundle
   (`mysql --ssl-mode=VERIFY_IDENTITY --ssl-ca=/opt/fa-api/ca/rds-ca-bundle.pem -h <rds-endpoint>
   -u admin -p`; `sudo apt-get install -y mysql-client` first), or from an operator machine
   through Session Manager port forwarding. Generate both passwords with
   `openssl rand -hex 24`: no spaces, quotes, `$`, `#` or backslashes (the scripts refuse them).
   Expected output: the two `SHOW GRANTS` results (the application account has only `USAGE`
   until phase E step 4).
2. **Secrets (G4).** Store the passwords straight in Secrets Manager: `fa-api/prod/runtime`
   (`DB_USER`, `DB_PASSWORD`) and `fa-api/prod/migration` (`DB_MIGRATION_USER`,
   `DB_MIGRATION_PASSWORD`). Never in a ticket, chat, file or shell history.
3. **Backup readiness** (`BACKUP_RESTORE.md` section 2): record in the change ticket the RDS
   backup retention, backup window and that point-in-time restore is available ("Latest
   restorable time" shown). Without this record, stop: decision AWS-7 is a go-live requirement.

## 7. Phase E: server, release and migration gate

1. **Bootstrap:**

   ```bash
   sudo apt-get update && sudo apt-get install -y git
   git clone --depth 1 https://github.com/dnyanesh121/advisor-group-company.git ~/fa
   git -C ~/fa fetch --depth 1 origin <sha> && git -C ~/fa checkout --detach <sha>
   sudo ~/fa/deploy/aws/scripts/setup-server.sh <api-domain> <ops-contact-email>
   ```

   Expected: Node `v22.x`, certificate obtained for `<api-domain>`, `certbot renew --dry-run`
   succeeds, unit `fa-api` enabled but not started.
2. **Configure:** edit `/etc/fa-api/config.env` (`DB_HOST` = the RDS endpoint name exactly;
   `DB_PORT=3306`, `DB_SSL_CA=/opt/fa-api/ca/rds-ca-bundle.pem` and `DB_NAME` as in the
   template; `CORS_PUBLIC_ORIGINS` per E4; keep `TRUST_PROXY=1` and `PROXY_DIAGNOSTICS=false`; set no
   `FAST2SMS_API_KEY`, so SMS stays off). Install the AWS CLI v2 (Ubuntu 24.04 has no `awscli`
   package; `setup-server.sh` does not install it), then write the secrets file:

   ```bash
   sudo snap install aws-cli --classic && aws --version        # aws-cli/2.x
   sudo ~/fa/deploy/aws/scripts/render-secrets.sh fa-api/prod/runtime
   ```

   Expected: `wrote /etc/fa-api/secrets.env (2 variables)`; no value is printed.
3. **Release:** move `fa-api-<sha>.tar.gz` and `.sha256` to `~/release-<sha>` on the instance
   through the private S3 bucket with 15-minute presigned URLs
   ([`RELEASE_TRANSFER.md`](RELEASE_TRANSFER.md) steps 1–5), then (its step 6)

   ```bash
   cd ~/release-<sha>
   sha256sum -c fa-api-<sha>.tar.gz.sha256          # must print: OK
   echo "<sha256 recorded in phase A>  fa-api-<sha>.tar.gz" | sha256sum -c -   # OK
   sudo ~/fa/deploy/aws/scripts/deploy-release.sh <sha> ~/release-<sha>/fa-api-<sha>.tar.gz
   ```

   Expected on a new server: **exit 3** ("release adds migrations") because no release is
   active yet. Nothing is started.
4. **Initialise the fresh database (GATE G5):**

   ```bash
   sudo ~/fa/deploy/aws/scripts/run-migrations.sh status /opt/fa-api/releases/<sha>
   ```

   * Expected: `No Completed Migration files Found.` and `Found 4 Pending Migration
     file/files.` Anything else (completed migrations on a database that should be new, an
     unknown migration, an error) → **stop**: `DB_HOST` may point at the wrong database.
   * Take a **manual RDS snapshot** of the empty instance (`pre-init-<sha>`) and wait until it is
     *Available*. Then:

     ```bash
     sudo ~/fa/deploy/aws/scripts/run-migrations.sh apply /opt/fa-api/releases/<sha>
     ```

     It asks for the migration account (or reads `MIGRATION_SECRET_ID`), shows the status,
     asks you to type `initialise`, confirm the snapshot and type the database name, then runs
     `npm run migrate` (`knex migrate:latest`): `Batch 1 run: 4 migrations`. Expected
     afterwards: `Found 4 Completed Migration file/files.` and `No Pending Migration files
     Found.` There is no separate seed step: migration `20261205000002_reference_data` inserts
     the 6 businesses, 4 enquiry statuses, 3 roles, 8 permissions and 12 role-permission links.
   * As the RDS master, apply the application grants:
     [`deploy/aws/sql/app-grants.sql`](../../deploy/aws/sql/app-grants.sql) (replace
     `<app-user>`). Expected: the `SHOW GRANTS` list with one line per table and no DDL.
   * Check the result (read-only, as the application account through the service):
     `sudo /opt/fa-api/bin/fa-api-run npm run check:config -- --db` inside
     `/opt/fa-api/releases/<sha>` → `Database reachable (SELECT 1 OK), TLS TLSv1.3 …`.

## 8. Phase F: start on EC2 with zero visitor traffic (GATE G6)

1. ```bash
   sudo ~/fa/deploy/aws/scripts/deploy-release.sh <sha> ~/release-<sha>/fa-api-<sha>.tar.gz --migrations-applied
   ```

   Expected: `checksum OK`, `release <sha> already installed; reusing it`, `check:config --db`
   passes, switch, restart, `healthy: …`, `DEPLOYED <sha>`, exit 0. On exit 1: if the
   configuration check failed, nothing was switched; if the health check failed, this first
   deployment has **no previous release to switch back to**, so `/opt/fa-api/current` stays on
   the failed release. Run `sudo systemctl stop fa-api`, read `journalctl -u fa-api -n 100
   --no-pager`, fix, and re-run the same command. No visitor is affected (no traffic yet).
2. **On the instance:** `systemctl is-active fa-api` → `active`;
   `journalctl -u fa-api -n 50 --no-pager` → `server started`, `host 127.0.0.1`, `port 5000`,
   `trustProxy 1`, no `fatal`; `sudo /opt/fa-api/bin/fa-api-run npm run check:config -- --db` → no
   `WARN`, TLS 1.2 or 1.3 to RDS.
3. **External checks** *(any machine)*:

   ```bash
   deploy/aws/scripts/verify-production.sh --api https://<api-domain> --ip <eip>
   ```

   Expected: `RESULT: all checks passed` (health and database, exact security headers sent once,
   404, admin endpoints 401, CORS allowed/refused, HTTP→HTTPS redirect, default-deny on the bare
   IP). Port 5000 from outside: refused or timed out.
4. **G7 first super_admin** (DB-3), in the same Session Manager session, with the named
   super-admin present:

   ```bash
   cd /opt/fa-api/current && sudo /opt/fa-api/bin/fa-api-run npm run admin:create
   ```

   The super-admin types their own e-mail, full name and password (12–128 characters, twice)
   at the prompts; the password prompts do not echo, so nothing reaches the screen, the
   session log, shell history or Git. Expected: `super_admin created (id …)`, and one
   `user.created` row in the audit log. A second run refuses (`A super_admin already exists`).
   The super-admin keeps the password in the company password manager and creates further
   admins through the admin API (`POST /api/v1/admin/users`). The app has no MFA (accepted
   risk) and no admin web UI.
5. **Admin login** once over `https://<api-domain>` with the new account: `Set-Cookie:
   __Host-fa_admin_sid=…; Secure; HttpOnly; SameSite=Strict`. Use the correct password; do not
   test the lockout in production.
6. **Monitoring:** `sudo ~/fa/deploy/aws/scripts/setup-cloudwatch-agent.sh` (`DEPLOYMENT_AWS.md`
   section 11). Expected: every line `PASS` and `RESULT: the CloudWatch agent can read every log
   file it ships`; any `FAIL` is a no-go. Then the alarms
   ([`deploy/aws/cloudwatch/alarms.md`](../../deploy/aws/cloudwatch/alarms.md)); check that the
   three log groups receive new events; send a test SNS notification and confirm it arrives;
   subscribe the same recipients to RDS event notifications and check the RDS alarms. Remove the release files from the instance and the bucket
   ([`RELEASE_TRANSFER.md`](RELEASE_TRANSFER.md) step 7).
7. **Soak:** leave the instance running with alarms active (proposal: at least 24 hours) before
   the cutover. Go/no-go: all of steps 1–6 passed, no alarm fired, blocking inputs of section 2
   closed.

## 9. Phase G: cutover (GATE G8)

1. Confirm the rollback target from phase A step 3 and that Render still passes the baseline.
2. Netlify → Site configuration → Environment variables: `VITE_API_URL` =
   `https://<api-domain>` (no trailing slash). Trigger a production deploy (clear cache).
3. Check *(any machine)*, once the deploy is published:

   ```bash
   deploy/aws/scripts/verify-production.sh --api https://<api-domain> \
     --frontend https://advisor-group-company.netlify.app --ip <eip>
   ```

   Expected: all checks passed, **including** `website: CSP connect-src allows
   https://<api-domain>` and `website: bundle … calls https://<api-domain>`.
4. Owner-approved test enquiry from the live website, marked as a test: `201`, visible in the
   admin list. The browser console shows no CSP or CORS error from the site's own code.
5. Watch for 60 minutes: `journalctl -u fa-api -f`, CloudWatch alarms, nginx 5xx.
6. Staff with the CSV export helper: set `FA_API_URL` to `https://<api-domain>`
   (`STAFF_CSV_EXPORT.md`).

**Rollback triggers** (any one): `/health` not ok for more than 2 minutes; a fatal or
database-unavailable alarm; enquiry submission fails from the website; CORS or CSP errors for the
API in the browser; an unexplained rise in 5xx.

**Rollback** (`ROLLBACK_RUNBOOK.md` section 6): Netlify → Deploys → the recorded previous deploy
→ **Publish deploy**. Then `verify-production.sh --api https://advisor-group-mysql-api.onrender.com
--frontend https://advisor-group-company.netlify.app` must pass. Enquiries received by EC2 stay in
RDS (nothing is lost). Render writes to its TiDB **test** database: export any enquiry it
receives after the rollback (read-only, by the owner) and re-enter it in RDS before the next
cutover attempt. Leave EC2 running (no traffic) for
diagnosis. Then set `VITE_API_URL` back to the Render URL so the next build matches.

## 10. Phase H: after the cutover

1. Keep Render running unchanged for the AWS-17 period.
2. Backup restore drill (`BACKUP_RESTORE.md` section 6) within the agreed time.
3. **G9 Render retirement:** suspend (do not delete) the Render service; rotate or remove the
   TiDB credentials it used (DB-1). Whether the TiDB Cloud test database is kept or deleted is a
   separate owner decision; this project changes nothing there. From here, rollback is on AWS
   only (`ROLLBACK_RUNBOOK.md` sections 1–4).
4. Code follow-up (normal pull request): replace the Render URL as the default `connect-src` in
   `frontend/public/_headers`, its tests and `frontend-ci.yml`; remove the `PROXY_DIAGNOSTICS`
   code (A6); update `ROLLBACK_RUNBOOK.md` section 6.
5. **Website move to S3 + CloudFront** (separate change, own approval, after the API has been
   stable): follow [`deploy/aws/frontend/README.md`](../../deploy/aws/frontend/README.md)
   (decisions FE-1 to FE-3). Netlify stays unchanged as its rollback until FE-3.

---

## 11. Rollback by phase

| Failure in | Action | Visitor impact |
|---|---|---|
| B–D | Delete what was created; nothing else uses it | none |
| E step 3 (checksum, pre-flight) | Fix the artifact or configuration; nothing was started | none |
| E step 4 (initialisation) | Stop; restore the `pre-init-<sha>` snapshot of the empty instance (or drop and recreate the empty database as the RDS master, then `db-users.sql`), fix the cause, run `apply` again; never `migrate:rollback` in production | none (no traffic yet) |
| F | `systemctl stop fa-api` (the first deployment has no previous release to switch back to) | none (no traffic yet) |
| G | Netlify **Publish deploy** of the previous build | about one minute |
| After G9 | `rollback-release.sh` to the previous EC2 release | per incident |

## 12. Evidence record (fill in during the go-live)

| Item | Value |
|---|---|
| Release SHA / backend-release run ID / sha256 | |
| Instance ID, region, `<eip>`, `<api-domain>` | |
| RDS endpoint, engine version, parameter group, backup retention | |
| RDS snapshot name/time before G5 (`pre-init-<sha>`) and before G8 | |
| `run-migrations.sh status` output (before and after) | |
| `verify-production.sh` result phase F / phase G (UTC times) | |
| `setup-cloudwatch-agent.sh --check` result (UTC time) | |
| Netlify deploy ID before and after the cutover | |
| Test enquiry ID (marked as test) | |
| Approver and UTC time of each gate G1–G9 | |
