# backend-mysql

Node.js 22 + Express 5 + MySQL 8 backend for First Advisor Group. It replaces the
MongoDB backend in `../backend` (kept only as the data-migration source and for the
approved rollback window). Design: *MySQL Migration Design V3.3* (plus the PC1/PC2
rejections recorded later).

## Status

| Area | State |
|---|---|
| Foundation: config validation, TLS-capable pool (mysql2/promise), logging with redaction, errors, health check | Done (Phase 2) |
| Schema: 13 tables (design §3.5) + reference data (§3.6) as Knex migrations | Done (Phase 2) |
| Admin auth (argon2id, lockout, temporary-password gate), DB sessions (30 min idle / 8 h absolute, 60 s cleanup sweeper), CSRF, RBAC + company scope, enquiries (list/detail/status/assign/classify/notes/soft delete), `GET /api/v1/admin/assignees`, users, businesses, audit logs, login/admin rate limits, `GET /api/contact` → 401 | Done (Phase 3) |
| `POST /api/contact` + `POST /api/v1/enquiries` (legacy contract), public CORS allow-list, 16 kB JSON body, public rate limit, durable SMS outbox (Fast2SMS, 60 s outbox sweeper, 3 per mobile per 24 h, manual retry with safeguards), scoped CSV export, OpenAPI document | Done (Phase 4) |
| Migration tooling (Phase 5A): validation, masked reports, decisions, idempotent batched upsert on `legacy_mongo_id`, dry run, `--since` watermark, reconciliation, duplicate detection, rollback export, aggregate field-length measurement. **Synthetic source only; no MongoDB adapter or driver** (docs/MIGRATION.md) | Done (Phase 5A) |
| MongoDB source adapter, E13 measurement, real dry run and load | Phase 5B (not authorized) |

### Provisional field limits (AS1)

Name 100, subject 150 and message 2000 characters are **provisional** (AS1 is conditional)
until the read-only field-length measurement of the legacy data (E13). They live in one
module, `src/config/limits.js`; `tests/integration/limits.test.js` fails if they and the
schema columns ever disagree. Lengths are counted in Unicode code points, like MySQL.
Strict SQL mode means oversized values are rejected, never truncated. **Production
cutover stays blocked until AS1 is final.**

## API

`docs/openapi.json` (OpenAPI 3.1) documents every route; a test keeps it in step with
the code.

### Public enquiry (`POST /api/contact`, alias `POST /api/v1/enquiries`)

* Same contract as the legacy backend for both website forms: `name` and 10-digit
  `mobile` required; `email`, `interest`, `subject`, `message` optional (empty = not
  supplied). Unknown fields are stripped.
* `interest`: empty → Unassigned; otherwise an exact, case-sensitive business name
  (AS4); anything else → 400. `email` uses the browser `type=email` rule (AS2).
* `201 { success: true, data: { id, createdAt } }`: no customer data echoed (AS3).
* JSON only (415 otherwise), 16 kB body (413), 5 requests / 10 min / IP shared by both
  paths (429 with `Retry-After`; logged with a hashed IP only).
* Browsers must come from an origin in `CORS_PUBLIC_ORIGINS`; requests without an
  `Origin` header (non-browser clients) are allowed.

### SMS outbox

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
and writes an `enquiry.exported` audit row (filters and row count only). Exported
files contain customer data: follow the handling rules in design §4.12.

## Data migration (Phase 5A)

`npm run data:migrate`, `npm run data:export-since` and `npm run data:measure`: see
[docs/MIGRATION.md](docs/MIGRATION.md). In Phase 5A they accept only generated synthetic
records (and only with a `*_test` database for the load); `--source mongo` is refused.

## Local setup

```bash
npm ci
cp .env.example .env        # fill in local values; never commit .env files
npm run migrate
npm start
```

## First super_admin

```bash
npm run admin:create   # interactive; password typed at a hidden prompt, never as an argument
```

Further users are created by a super_admin through `POST /api/v1/admin/users` with a
temporary password that must be changed at first login (AS9).

## Tests

Integration tests need a **disposable** MySQL 8 database whose name ends in `_test`
(the suite drops and recreates tables and refuses any other name). Put its settings
in a git-ignored `.env.test`, then:

```bash
npm test                 # unit + API (no database)
npm run test:integration # real MySQL
npm run test:ci          # everything + 80 % coverage gate
```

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
