# 15. Production Deployment and Rollback Plan

> **Status: PLAN – NOT EXECUTED.** Nothing on this page has been carried out. Every production step needs explicit owner approval at the time. The current system (Netlify, Render, TiDB Cloud test database) stays unchanged until the cutover is approved. The AWS API uses a **new Amazon RDS for MySQL 8.4** database; no TiDB data is migrated (AWS-15).

| | |
|---|---|
| Documented commit | `8052e44` + RDS fresh-database changes (2026-12-17) |
| Based on | `backend-mysql/docs/DEPLOYMENT_AWS.md` §4, §8–10 (EC2 + Amazon RDS), `GO_LIVE_PRODUCTION.md`, `ROLLBACK_RUNBOOK.md`, `PRODUCTION_CHECKLIST.md`, `deploy/aws/scripts/`, `src/db/rollback.js`, `scripts/migrate-rollback.js` |

## 15.1 Release stages

```mermaid
flowchart TD
    A[1. Merge approved PRs to main<br/>CI green on MySQL 8.0 and 8.4] --> B[2. AWS resources: VPC, sg-rds,<br/>RDS MySQL 8.4, EC2, secrets]
    B --> C[3. db-users.sql as RDS master<br/>passwords into Secrets Manager]
    C --> D[4. setup-server.sh: nginx, TLS,<br/>checksum-verified RDS CA bundle]
    D --> E[5. Snapshot of the empty instance →<br/>run-migrations.sh apply: initialise<br/>→ app-grants.sql]
    E --> F[6. Deploy API on EC2<br/>first super_admin, zero-traffic validation]
    F --> H[7. Rebuild Netlify site with new VITE_API_URL]
    H --> I[8. Monitor; Render kept as fallback<br/>on its own TiDB test database]
    I --> J[9. After stable period:<br/>update public/_headers + CI URL,<br/>retire Render with approval]
```

## 15.2 Pre-deployment gates

| # | Gate | Evidence |
|---|---|---|
| G1 | `fix/app-level-blockers` reviewed and merged to `main` with owner approval | ✅ PR #8, merge commit `da37269` (2026-12-12) |
| G2 | `backend-mysql-ci`, `frontend-ci`, `secret-scan` green on the release commit | Actions links |
| G3 | RDS created as specified (private, encrypted, backups + point-in-time restore, `require_secure_transport=1`); `db-users.sql` run | RDS console record; `SHOW GRANTS` output |
| G4 | RDS backup retention and point-in-time restore recorded; manual snapshot `pre-init-<sha>` *Available* | Record |
| G5 | Fresh database initialised (4 applied, none pending); application account has exactly the grants of `deploy/aws/sql/app-grants.sql` | `run-migrations.sh status`; `SHOW GRANTS` output |
| G6 | AWS decisions (page 14 §14.9, `DEPLOYMENT_AWS.md` §12) made | Decision log |
| G7 | Zero-traffic validation on the production EC2 instance (`verify-production.sh`), replacing a staging rehearsal (AWS-12 closed) | Script output; see `GO_LIVE_PRODUCTION.md` |
| G8 | Rollback owner and communication contacts named | On-call list |

## 15.3 Fresh database initialisation

The RDS database starts empty. There is no TiDB data to move and no separate seed command:
the 4 migrations create every table, and migration `20261205000002_reference_data` inserts the
6 businesses, 4 enquiry statuses, 3 roles, 8 permissions and 12 role-permission links.

On the EC2 instance (credentials typed at hidden prompts or read from Secrets Manager, never
stored):

```bash
sudo deploy/aws/scripts/run-migrations.sh status /opt/fa-api/releases/<sha>   # expect: No Completed Migration files Found. / 4 pending
sudo deploy/aws/scripts/run-migrations.sh apply  /opt/fa-api/releases/<sha>   # after the manual snapshot (G4)
# apply asks you to type "initialise", confirm the RDS snapshot (yes) and type the database name;
# then shows the status again: expect 4 applied, 0 pending
```

Then, as the RDS master, `deploy/aws/sql/app-grants.sql`; then the first super-admin with
`sudo /opt/fa-api/bin/fa-api-run npm run admin:create` (the named super-admin types the password
at hidden prompts). Rehearsed end to end on MySQL 8.4.13 with TLS required (2026-12-17).

## 15.4 Cutover (Render → EC2)

| Step | Action | Verify |
|---|---|---|
| C1 | EC2 API live on `https://<api-domain>`, connected to RDS | `PRODUCTION_CHECKLIST.md` sections C–E; page 14 §14.7 |
| C2 | Confirm the EC2 `CORS_PUBLIC_ORIGINS` contains the Netlify origin | Browser enquiry from a test build |
| C3 | Netlify: set `VITE_API_URL=https://<api-domain>` and trigger a build | Build log; `dist/_headers` `connect-src` now includes `<api-domain>` (added by `apiCsp.js`) |
| C4 | Publish; record the time | Site loads; CSP has no violations in the browser console |
| C5 | Submit one agreed test enquiry | 201; visible through the admin API on EC2; `enquiry received` log on EC2 |
| C6 | Watch logs and `/health` for an agreed period | No `fatal` or `unhandled error`; 429 rate normal |
| C7 | Follow-up commit: add `<api-domain>` to `connect-src` in `public/_headers`, change the `frontend-ci` build URL, remove the Render origin once Render is retired | CI green (`cmp` passes again) |

Admins log in to the new API with the accounts created on RDS (the TiDB admin accounts are not carried over); sessions are cookie-bound to the API host.

## 15.5 Rollback plans

### R1 – Frontend rollback (fastest)

If enquiries fail after C4: in Netlify, **publish the previous deploy** (built with the Render URL) or rebuild with `VITE_API_URL=https://advisor-group-mysql-api.onrender.com`. Render uses its **TiDB test database, not RDS**: enquiries already received by AWS stay in RDS, and enquiries sent to Render after the rollback must be exported from TiDB and re-entered in RDS before the next attempt. This works only while Render is kept running. **Do not disable Render until the AWS deployment is accepted.**

### R2 – API release rollback on EC2

```bash
sudo deploy/aws/scripts/rollback-release.sh            # previous release
sudo deploy/aws/scripts/rollback-release.sh <git-sha>  # a specific installed release
curl -s https://<api-domain>/health
```

Use this only when no migration ran, or when the migrations are backwards compatible (the script
warns and asks you to type `ROLLBACK` if the active release has migrations the target lacks).
`deploy-release.sh` also rolls back **automatically** when the new release fails its health
check. Both paths were rehearsed locally in an Ubuntu 24.04 systemd container (2026-12-12).
Full procedure: `backend-mysql/docs/ROLLBACK_RUNBOOK.md`.

### R3 – Database

| Situation | Action |
|---|---|
| First initialisation failed | No traffic yet: restore the `pre-init-<sha>` snapshot (or recreate the empty database), fix the cause, run `apply` again |
| Later migration failed part-way | DDL is not transactional: inspect `migrate:status` and the schema; **fix forward** with a corrected migration |
| Data damaged | RDS point-in-time restore or snapshot restore into a **new** instance, verify, then repoint `DB_HOST`. Export enquiries received after the restore point first (`GET /enquiries/export?from=…`) |
| Last resort | `npm run migrate:rollback -- --confirm-production-rollback=<DB_NAME>` (guarded; see below), owner decision, after a fresh backup |

Policy: **never roll back a migration in production as a routine step.**

### Guarded rollback command (`src/db/rollback.js`)

| Rule | Behaviour |
|---|---|
| `NODE_ENV` | Must be set explicitly (`development`, `test`, `production`) |
| Scope | Rolls back **one batch** only |
| Protected target | `NODE_ENV=production`, or `DB_SSL=true`, or a non-loopback `DB_HOST` |
| Protected target requirement | `--confirm-production-rollback=<DB_NAME>` must equal the configured database name |
| Initial schema | A batch containing `20261205000001_initial_schema` is **never** rolled back on a protected target (its `down` drops all tables) |
| Raw Knex | `knex migrate:rollback` / `migrate:down` through `knexfile.js` are refused on protected targets |
| Exit codes | 0 success, 2 refused, 1 error |

## 15.6 Incident quick reference

| Symptom | First checks |
|---|---|
| `/health` 503 | RDS status and events; `sg-rds` allows 3306 from `sg-fa-api`; `DB_HOST` is the endpoint name; `DB_SSL_CA` readable; journal `health check: database unavailable` |
| 502 from nginx | `systemctl status fa-api`; journal `startup failed` / `unexpected process error`; `systemctl reset-failed fa-api` after fixing |
| Service will not start | Journal lists invalid variable **names** |
| Many 429 | `TRUST_PROXY` vs the nginx `X-Forwarded-For` line |
| Website shows "can't reach our server" | `VITE_API_URL` in the build; CSP `connect-src`; CORS origin list |
| 403 `ORIGIN_NOT_ALLOWED` on enquiries | Website origin missing from `CORS_PUBLIC_ORIGINS` |

Suspected credential exposure: rotate the affected credential **with owner approval**, re-render `secrets.env`, restart, verify. To end every admin session at once: `sudo /opt/fa-api/bin/fa-api-run npm run sessions:revoke-all` (dry run), then the same with `-- --confirm-revoke-all-sessions=<database name>`; it does not change passwords, so rotate an exposed password separately. Who may run it and when is decision AWS-13.
