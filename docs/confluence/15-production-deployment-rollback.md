# 15. Production Deployment and Rollback Plan

> **Status: PLAN – NOT EXECUTED.** Nothing on this page has been carried out. Every production step needs explicit owner approval at the time. The current production system (Netlify, Render, TiDB Cloud) stays unchanged until the cutover is approved.

| | |
|---|---|
| Documented commit | `3353a37` |
| Based on | `backend-mysql/docs/DEPLOYMENT_AWS.md` §8–10 (TiDB Cloud + EC2), `ROLLBACK_RUNBOOK.md`, `PRODUCTION_CHECKLIST.md`, `deploy/aws/scripts/`, `src/db/rollback.js`, `scripts/migrate-rollback.js` |

## 15.1 Release stages

```mermaid
flowchart TD
    A[1. Merge approved PR to main<br/>CI green] --> B[2. Production DB read-only checks<br/>TIDB-PRODUCTION.md §4]
    B --> C{Migration 20261207000001<br/>applied?}
    C -- no --> D[3. Backup confirmed → apply migration<br/>as migration account]
    C -- yes --> E
    D --> E[4. Build EC2 + nginx + TLS<br/>direct production, no staging]
    E --> F[5. Deploy API on EC2<br/>zero-traffic validation on api domain]
    F --> G[6. TiDB access for EC2<br/>keep Render access]
    G --> H[7. Rebuild Netlify site with new VITE_API_URL]
    H --> I[8. Monitor; Render kept as warm fallback]
    I --> J[9. After stable period:<br/>update public/_headers + CI URL,<br/>retire Render with approval]
```

## 15.2 Pre-deployment gates

| # | Gate | Evidence |
|---|---|---|
| G1 | `fix/app-level-blockers` reviewed and merged to `main` with owner approval | ✅ PR #8, merge commit `da37269` (2026-12-12) |
| G2 | `backend-mysql-ci`, `frontend-ci`, `secret-scan` green on the release commit | Actions links |
| G3 | Production DB checks run read-only (`TIDB-PRODUCTION.md` §4.1–4.4): version, nullability, CHECK and FK status, orphans | Recorded results |
| G4 | Backup or restore point confirmed in TiDB Cloud | Screenshot or record |
| G5 | Application account uses the table-level grants in `deploy/aws/sql/app-grants.sql` (page 6) | Owner sign-off; `SHOW GRANTS` output |
| G6 | AWS decisions (page 14 §14.9, `DEPLOYMENT_AWS.md` §12) made | Decision log |
| G7 | Zero-traffic validation on the production EC2 instance (`verify-production.sh`), replacing a staging rehearsal (AWS-12 closed) | Script output; see `GO_LIVE_PRODUCTION.md` |
| G8 | Rollback owner and communication contacts named | On-call list |

## 15.3 Database migration step (only if not yet applied)

As of the read-only check on 2026-12-07 recorded in `TIDB-PRODUCTION.md`, production had **not** applied `20261207000001`. `email`/`message` were nullable, the audit indexes were missing, and there were 0 NULL or blank values. The current state is unknown.

On the EC2 instance (prepared script; credentials are typed at hidden prompts or read from
Secrets Manager, and never stored):

```bash
sudo deploy/aws/scripts/run-migrations.sh status /opt/fa-api/releases/<sha>
sudo deploy/aws/scripts/run-migrations.sh apply  /opt/fa-api/releases/<sha>   # only after G3 and G4
# apply asks: backup confirmed? (yes) and the database name; then shows the status again: expect 4 applied, 0 pending
```

The migration is idempotent and refuses to run if NULL values exist. It runs one DDL statement at a time.

## 15.4 Cutover (Render → EC2)

| Step | Action | Verify |
|---|---|---|
| C1 | EC2 API live on `https://<api-domain>`, connected to TiDB | `PRODUCTION_CHECKLIST.md` sections C–E; page 14 §14.7 |
| C2 | Confirm the EC2 `CORS_PUBLIC_ORIGINS` contains the Netlify origin | Browser enquiry from a test build |
| C3 | Netlify: set `VITE_API_URL=https://<api-domain>` and trigger a build | Build log; `dist/_headers` `connect-src` now includes `<api-domain>` (added by `apiCsp.js`) |
| C4 | Publish; record the time | Site loads; CSP has no violations in the browser console |
| C5 | Submit one agreed test enquiry | 201; visible through the admin API on EC2; `enquiry received` log on EC2 |
| C6 | Watch logs and `/health` for an agreed period | No `fatal` or `unhandled error`; 429 rate normal |
| C7 | Follow-up commit: add `<api-domain>` to `connect-src` in `public/_headers`, change the `frontend-ci` build URL, remove the Render origin once Render is retired | CI green (`cmp` passes again) |

Admin users will need to log in again after the switch; sessions are cookie-bound to the API host.

## 15.5 Rollback plans

### R1 – Frontend rollback (fastest)

If enquiries fail after C4: in Netlify, **publish the previous deploy** (built with the Render URL) or rebuild with `VITE_API_URL=https://advisor-group-mysql-api.onrender.com`. Render keeps serving the same TiDB database, so no data is lost. This works only while Render is kept running and allowed to reach TiDB. **Do not disable Render until the AWS deployment is accepted.**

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
| Migration failed part-way | DDL is not transactional: inspect `migrate:status` and the schema; **fix forward** with a corrected migration |
| Data damaged | Restore from TiDB Cloud backup into a **new** cluster or database, verify, then repoint `DB_HOST`. Export enquiries received after the restore point first (`GET /enquiries/export?from=…`) |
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
| `/health` 503 | TiDB Cloud status; IP access list or private endpoint; `DB_HOST`; journal `health check: database unavailable` |
| 502 from nginx | `systemctl status fa-api`; journal `startup failed` / `unexpected process error`; `systemctl reset-failed fa-api` after fixing |
| Service will not start | Journal lists invalid variable **names** |
| Many 429 | `TRUST_PROXY` vs the nginx `X-Forwarded-For` line |
| Website shows "can't reach our server" | `VITE_API_URL` in the build; CSP `connect-src`; CORS origin list |
| 403 `ORIGIN_NOT_ALLOWED` on enquiries | Website origin missing from `CORS_PUBLIC_ORIGINS` |

Suspected credential exposure: rotate the affected credential **with owner approval**, re-render `secrets.env`, restart, verify. Emergency revocation of all admin sessions has not been designed (decision AWS-13).
