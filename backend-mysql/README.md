# backend-mysql

Node.js 22 + Express 5 + MySQL 8 backend for First Advisor Group, and the project's only
backend. It replaced the legacy MongoDB backend, which has been **permanently retired**:
its code (`../backend`) was removed from the repository, and its Render service and
MongoDB Atlas cluster were deleted. Rollback to it is **not possible**.
Design: *MySQL Migration Design V3.3* (plus the PC1/PC2 rejections and the fresh-start
decision recorded later).

**Fresh start (approved):** MySQL starts with zero enquiries. No historical MongoDB
enquiries are imported, so there is no data-migration tooling (AS13, E13 and E8 are
obsolete). The legacy MongoDB data no longer exists: the Atlas cluster was deleted when
the old backend was retired (P1 closed).

## Status

| Area | State |
|---|---|
| Foundation: config validation, TLS-capable pool (mysql2/promise), logging with redaction, errors, health check | Done (Phase 2) |
| Schema: 13 tables (design §3.5) + reference data (§3.6) as Knex migrations | Done (Phase 2) |
| Admin auth (argon2id, lockout, temporary-password gate), DB sessions (30 min idle / 8 h absolute, 60 s cleanup sweeper), CSRF, RBAC + company scope, enquiries (list/detail/status/assign/classify/notes/soft delete), `GET /api/v1/admin/assignees`, users, businesses, audit logs, login/admin rate limits, `GET /api/contact` → 401 | Done (Phase 3) |
| `POST /api/contact` + `POST /api/v1/enquiries` (legacy contract), public CORS allow-list, 16 kB JSON body, public rate limit, durable SMS outbox (Fast2SMS, 60 s outbox sweeper, 3 per mobile per 24 h, manual retry with safeguards), scoped CSV export, OpenAPI document | Done (Phase 4) |
| Fresh start: Phase 5A migration tooling removed; `enquiries.legacy_mongo_id` dropped by a reversible migration; AS1 limits final | Done |
| Local development guide (`docs/LOCAL_DEVELOPMENT.md`), `.nvmrc`, `npm run dev`, local enquiry examples; bounded graceful shutdown (10 s) and safe logging of unexpected process errors | Done (Phase 6A) |

### Field limits (AS1, final)

Name 100, subject 150 and message 2000 characters (email 254). They live in one module,
`src/config/limits.js`; `tests/integration/limits.test.js` fails if they and the schema
columns ever disagree. Lengths are counted in Unicode code points, like MySQL. Strict SQL
mode means oversized values are rejected, never truncated.

## API

`docs/openapi.json` (OpenAPI 3.1) documents every route; a test keeps it in step with
the code.

### Public enquiry (`POST /api/contact`, alias `POST /api/v1/enquiries`)

* Same endpoints and response shapes as the legacy backend for both website forms.
  Required: `name` (trimmed, 2–100 characters), `mobile` (exactly 10 digits; spaces,
  letters, symbols, `+91` and one repeated digit such as `9999999999` are rejected),
  `email` (stored lower-case) and `message` (at most 2000 characters). Optional:
  `interest`, `subject` (at most 150; empty = not supplied). Unknown fields are stripped.
  A 400 lists one message per invalid field.
* `interest`: empty → Unassigned; otherwise an exact, case-sensitive business name
  (AS4); anything else → 400. `email` uses the browser `type=email` rule (AS2).
* `201 { success: true, data: { id, createdAt } }`: no customer data echoed (AS3).
* JSON only (415 otherwise), 16 kB body (413), 5 requests / 10 min / IP shared by both
  paths (429 with `Retry-After`; logged with a hashed IP only).
* Browsers must come from an origin in `CORS_PUBLIC_ORIGINS`; requests without an
  `Origin` header (non-browser clients) are allowed.

### SMS outbox

**SMS sending is currently switched off.** `SECURITY.sms.sendingEnabled` in
`src/config/security.js` is `false`: no SMS is sent to anyone (on submission, by the sweeper
or by a manual retry), even when `FAST2SMS_API_KEY` is set. Enquiries are still saved, and each
outbox row is recorded as `skipped/sms_disabled`; manual retry answers `409 SMS_DISABLED`.
To turn SMS back on, set it to `true` (the behaviour below then applies unchanged).

The enquiry and its outbox row are written in one transaction. The SMS is sent after
the response, so an SMS problem never fails a submission. Without `FAST2SMS_API_KEY`
each row is recorded as `skipped/no_api_key`. A separate 60 s sweeper sends pending
rows and marks rows stuck in `sending` for over 5 minutes as `failed/unknown_outcome`.
Failed SMS are never retried automatically: an admin uses
`POST /api/v1/admin/enquiries/:id/sms/retry` (409 codes: `SMS_DISABLED`,
`SMS_RETRY_IN_PROGRESS`, `SMS_ALREADY_SENT`, `SMS_RETRY_NOT_ALLOWED`,
`SMS_OUTCOME_UNKNOWN`, `SMS_DAILY_LIMIT`).

### CSV export

`GET /api/v1/admin/enquiries/export` takes the list filters, returns UTF-8 CSV with a
BOM, `Cache-Control: no-store`, formula-injection protection, 10 exports / hour / user,
and writes an `enquiry.exported` audit row (filters and row count only). If the download
stops part-way (client disconnect or a server error), a second `enquiry.export_incomplete`
audit row records how many rows were written and why. Exported
files contain customer data: follow the handling rules in design §4.12.

Date filters (`from`, `to`; also on `GET /api/v1/admin/enquiries`): a date only
(`YYYY-MM-DD`) is a whole calendar day in India Standard Time (Asia/Kolkata, UTC+05:30).
`from` starts at 00:00 IST; `to` includes the whole day (it ends before 00:00 IST on the
next day). A full ISO 8601 timestamp with `Z` or an offset is used exactly, both ends
inclusive. `Created At (UTC)` in the file stays in UTC. (`GET /api/v1/admin/audit-logs`
keeps its UTC meaning for date-only values.)

**Staff without an Admin Panel** download the CSV with the Windows PowerShell helper
`scripts/export-enquiries.ps1`: it signs in through this API (hidden password prompt,
temporary-password change), downloads with optional date, business and status filters,
and signs out. Step-by-step guide for non-technical staff:
**[docs/STAFF_CSV_EXPORT.md](docs/STAFF_CSV_EXPORT.md)**.

## Rollback hand-off (D7) — no longer applicable

Historical: D7 planned to hand MySQL enquiries back to the MongoDB backend if the cutover
were rolled back. That backend, its Render service and its database have been deleted, so
**there is no rollback target**. Problems are fixed forward in this backend (see
[docs/ROLLBACK_RUNBOOK.md](docs/ROLLBACK_RUNBOOK.md)). The admin export
(`GET /api/v1/admin/enquiries/export`, see *CSV export*) remains the way to take enquiries
out of MySQL; the file contains PII: handle it as design §10.3 requires.

## Local setup

Full step-by-step guide: **[docs/LOCAL_DEVELOPMENT.md](docs/LOCAL_DEVELOPMENT.md)**
(MySQL 8 database and least-privilege users, native or Docker; `.env` for plain-HTTP
local use; migrations; first admin; start/stop; both website forms; admin login and
CSRF with curl; tests; troubleshooting). In short:

```bash
nvm use                     # Node 22 (.nvmrc)
npm ci
cp .env.example .env        # fill in local values; never commit .env files
# migrations run as the migration account (see the guide, section 5)
DB_MIGRATION_USER=fa_migrator DB_MIGRATION_PASSWORD="$MIGRATOR_PASSWORD" npm run migrate
npm run admin:create        # first super_admin
npm run dev                 # or npm start; stop with Ctrl+C
bash scripts/local-enquiry-examples.sh   # one enquiry per website form, local API only
```

## AWS deployment (prepared, not deployed)

Target: one **AWS EC2** instance (Ubuntu 24.04, Node.js 22) behind **nginx with Let's
Encrypt HTTPS**, run by **systemd**, using the existing **TiDB Cloud** database; the frontend
stays on Netlify. No AWS resources exist yet; the API currently runs on Render.

| Document | Contents |
|---|---|
| [docs/DEPLOYMENT_AWS.md](docs/DEPLOYMENT_AWS.md) | architecture, AWS resources, network, TiDB connectivity and least-privilege accounts, secrets, nginx/`TRUST_PROXY`, systemd, first deployment, releases, verification, monitoring, decisions |
| [../deploy/aws/](../deploy/aws/README.md) | the nginx, systemd, CloudWatch and logrotate files and the setup/deploy/rollback/migration scripts |
| [docs/PRODUCTION_CHECKLIST.md](docs/PRODUCTION_CHECKLIST.md) | go-live checklist (done / pending) |
| [docs/ROLLBACK_RUNBOOK.md](docs/ROLLBACK_RUNBOOK.md) | rollback of code, configuration, database and frontend |
| [docs/ENVIRONMENT_VARIABLES.md](docs/ENVIRONMENT_VARIABLES.md) | every variable and its production value |
| [docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md) | TiDB Cloud backups, restore and restore drill |

Check a configuration without starting the API (never prints secrets):

```bash
npm run check:config            # validate the environment
npm run check:config -- --db    # also connect: SELECT 1 and the negotiated TLS version
```

**Database:** TiDB Cloud (`advisor_group_company`) stays the production database; there is
no move to RDS. TiDB differences and read-only checks:
[docs/database/TIDB-PRODUCTION.md](docs/database/TIDB-PRODUCTION.md).

Database design and ER diagram: [docs/database/DATABASE-DESIGN.md](docs/database/DATABASE-DESIGN.md).

## Process lifecycle

SIGTERM or SIGINT starts a graceful shutdown: stop the background jobs, stop accepting
connections and let in-flight requests finish, wait for SMS sends in progress, close the
database pool, exit 0. It is bounded by `SHUTDOWN_TIMEOUT_MS` (10 s, `src/lib/lifecycle.js`):
past that the process logs `graceful shutdown timed out; forcing exit` and exits 1, so a
process manager should allow longer than 10 s before it kills the process. An uncaught
exception or unhandled promise rejection is logged with the error class, code and stack
frames only (never the message, which could contain customer data), then the same bounded
shutdown runs and the process exits 1.

## First super_admin

```bash
npm run admin:create   # interactive; password typed at a hidden prompt, never as an argument
```

Further users are created by a super_admin through `POST /api/v1/admin/users` with a
temporary password that must be changed at first login (AS9).

## Emergency: end every admin session

For a suspected break-in or a leaked session cookie (decision AWS-13; who may run it and when
is still the owner's decision):

```bash
npm run sessions:revoke-all                                                  # dry run: counts only
npm run sessions:revoke-all -- --confirm-revoke-all-sessions=<database name>  # ends every session
```

The confirmed run ends every session that is not yet revoked, in one transaction, and writes
one audit row (`auth.sessions_revoked_all`, counts only). Each admin is signed out on their
next request and must log in again; accounts, passwords and roles are not changed, so rotate
any exposed password separately. A wrong or empty confirmation is refused before connecting.
On the planned AWS server run it like the other commands:
`sudo /opt/fa-api/bin/fa-api-run npm run sessions:revoke-all`.

## Tests

Integration tests need a **disposable** MySQL 8 database whose name ends in `_test`
(the suite drops and recreates tables and refuses any other name). Put its settings
in a git-ignored `.env.test`, then:

```bash
npm test                 # unit + API (no database)
npm run test:integration # real MySQL
npm run test:ci          # everything + 80 % coverage gate
```

**Run the tests on Linux or WSL2.** The deployment checks in `tests/unit/deployConfig.test.js` run
the scripts with `bash` and check their executable bit and their exact LF line endings, so on plain
Windows they fail (no `bash`, no executable bit on NTFS). Clone inside WSL2 (for example `~/`, not
`/mnt/c/...`) and run the tests there. `.gitattributes` keeps the deployment files LF on every
checkout; a clone made before it was added still has CRLF copies until it is cloned again.

Tests never send a real SMS: they inject a fake Fast2SMS transport, the test setup
removes any `FAST2SMS_API_KEY`, and the real transport refuses to run when
`NODE_ENV=test`.

## Fixed values

Session timeouts, sweeper intervals, SMS cap and rate limits are constants in
`src/config/security.js` (AS8, AS15, D5, D6, P7), not environment variables.

## Environment variables

See `.env.example` for every name. Phase 4 adds `CORS_PUBLIC_ORIGINS` (required in
production) and `FAST2SMS_API_KEY` (optional). `TRUST_PROXY` must match the number of
proxies in front of the app (E3): with the wrong value the per-IP public rate limit
would count every visitor as one address.

* `HOST`: interface to listen on. Unset: all interfaces outside production (unchanged);
  `127.0.0.1` in production, so only a reverse proxy on the same machine can reach the API.
  Set it explicitly to change that.
* `DB_MIGRATION_USER` / `DB_MIGRATION_PASSWORD` (optional, set both or neither): the
  account `npm run migrate`, `migrate:status` and `migrate:rollback` connect with
  (`knexfile.js`). The running API never uses them: its pool always connects as `DB_USER`.
  When unset, migrations fall back to `DB_USER` / `DB_PASSWORD`.

## Migration rollback safety

`npm run migrate:rollback` (`scripts/migrate-rollback.js`, `src/db/rollback.js`) rolls back
**one batch** only, newest migration first; there is no "roll back everything" command.

* All migration commands (`migrate`, `migrate:status`, `migrate:rollback`, raw `knex`) refuse
  to run unless `NODE_ENV` is set explicitly to `development`, `test` or `production`
  (a local `.env` may supply it). A shell that forgot `NODE_ENV` can never fall back to the
  unprotected behaviour. The API itself keeps its default (`development`).
* A **protected** database is any of: `NODE_ENV=production`, `DB_SSL=true`, or a `DB_HOST`
  that is not a loopback address (`localhost`, `127.x.x.x`, `::1`). Database names play no
  part.
* On a local, non-TLS, non-production database it runs without confirmation.
* On a protected database it is refused unless deliberately confirmed with the exact
  database name: `npm run migrate:rollback -- --confirm-production-rollback=<DB_NAME>`.
  The check happens before any database connection.
* On a protected database a batch containing the initial schema migration is always
  refused, even when confirmed (its rollback drops every table): fix forward or restore
  from a backup.
* The raw Knex commands `knex migrate:rollback` and `knex migrate:down` are refused on
  protected databases by `knexfile.js`.
* Errors are reported by code only (no messages, stack traces or credentials).
* Exit codes: 0 rolled back or nothing to do, 2 refused, 1 error.
