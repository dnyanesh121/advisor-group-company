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
| `POST /api/contact` (legacy contract), SMS outbox + retry, CSV export, public rate limit and CORS | Phase 4 |
| MongoDB → MySQL migration script and dry-run | Phase 5 |

`enquiries.full_name` (100) and `enquiries.subject` (150) sizes are **provisional** until
the AS1 field-length measurement (E13). Strict SQL mode means oversized values are
rejected, never truncated.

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

## Fixed values

Session timeouts, sweeper intervals, SMS cap and rate limits are constants in
`src/config/security.js` (AS8, AS15, D5, D6, P7), not environment variables.
