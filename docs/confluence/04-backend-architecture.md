# 4. Backend Architecture

| | |
|---|---|
| Documented commit | `3353a37` |
| Code location | `backend-mysql/` |
| Entry point | `src/server.js` (process lifecycle) → `src/app.js` (Express application) |

## 4.1 Source layout

| Path | Responsibility |
|---|---|
| `src/server.js` | Loads configuration, creates the database pool, checks the database (`SELECT 1`), starts the HTTP server and the two background jobs, handles shutdown |
| `src/app.js` | Builds the Express app: middleware order, `/` and `/health`, routers, 404 and error handlers |
| `src/config/env.js` | Environment schema (zod) and production rules; loads `.env` outside production only |
| `src/config/database.js` | `mysql2` pool and Knex migration configuration (TLS, `sql_mode`, UTC) |
| `src/config/security.js` | Fixed security values (timeouts, rate limits, lockout, password lengths, body limits, SMS switch) |
| `src/config/limits.js` | Enquiry field length limits |
| `src/routes/public.js` | Public enquiry endpoints |
| `src/routes/admin.js` | Admin router and its middleware pipeline |
| `src/legacy/contact.routes.js` | `GET /api/contact`: always returns 401 (old listing endpoint closed) |
| `src/middlewares/` | Request ID, HTTP logging, CORS, rate limiting, session/CSRF/origin checks, 404, errors, temporary proxy diagnostics |
| `src/modules/auth/` | Login, sessions, password changes, permission and scope loading |
| `src/modules/enquiries/` | Submission, list/detail/update/delete, notes, SMS retry, CSV export |
| `src/modules/admin-users/` | User management and assignee eligibility |
| `src/modules/businesses/` | Business list and management |
| `src/modules/audit/` | Audit log writing and reading |
| `src/modules/sms/` | Fast2SMS client, message template, durable outbox |
| `src/jobs/` | Session sweeper and SMS outbox sweeper |
| `src/lib/` | Shared helpers: cookies, CSV, date ranges, DB transactions, errors, lifecycle, logger, password policy, validation |
| `src/db/migrations/` | Four Knex migrations |
| `src/db/rollback.js` | Guarded migration rollback |
| `scripts/` | `create-admin.js`, `migrate-rollback.js`, `export-enquiries.ps1`, `local-enquiry-examples.sh` |

## 4.2 Request pipeline

```mermaid
flowchart TD
    A[Incoming request] --> B[x-powered-by disabled<br/>trust proxy = TRUST_PROXY]
    B --> C[requestId<br/>accept valid UUID X-Request-Id or generate one]
    C --> D[httpLogger<br/>path only, no query string]
    D --> E[proxyDiagnostics<br/>temporary, off by default]
    E --> F[helmet<br/>CSP default-src 'none'; frame-ancestors 'none']
    F --> G{Route}
    G -->|GET /| H["Backend Running"]
    G -->|GET /health| I[SELECT 1, 3 s timeout]
    G -->|/api/contact, /api/v1/enquiries| J[Public router]
    G -->|GET /api/contact| K[Legacy router → 401]
    G -->|/api/v1/admin/*| L[Admin router]
    G -->|anything else| M[404 Not found]
    J & L --> N[errorHandler]
```

### Public router

`publicCors` → `publicEnquiryLimiter` (5 per 10 min per IP, shared by both paths) → `jsonOnly` (415) → `express.json` (16 kB) → zod validation → `submitEnquiry` transaction → 201 → SMS dispatch after the response (only when SMS is enabled).

### Admin router (`/api/v1/admin`)

```mermaid
flowchart LR
    O[originCheck<br/>CORS_ADMIN_ORIGINS] --> J[jsonOnly] --> B[express.json 50 kB]
    B --> L[loginRouter<br/>POST /auth/login<br/>10 / 15 min / IP]
    L --> A[requireAuth<br/>session cookie → 401]
    A --> R[adminApiLimiter<br/>300 / 15 min / session]
    R --> C[csrf<br/>non-GET needs X-CSRF-Token]
    C --> P[requirePasswordCurrent<br/>temporary password gate]
    P --> M[Module routers<br/>permission + company scope]
    M --> N[404 for unknown admin paths]
```

## 4.3 Data access

- `mysql2/promise` pool; SQL is written by hand with `?` placeholders (no ORM). Knex is used only for migrations.
- `lib/db.js` provides `withTransaction`, which commits or rolls back one connection.
- Every pool connection sets a strict `sql_mode` (`STRICT_TRANS_TABLES, NO_ZERO_IN_DATE, NO_ZERO_DATE, ERROR_FOR_DIVISION_BY_ZERO, NO_ENGINE_SUBSTITUTION, ONLY_FULL_GROUP_BY`) and `time_zone = '+00:00'`.
- Driver options: `charset utf8mb4`, `timezone 'Z'`, `bigNumberStrings`, keep-alive, `waitForConnections`, `connectionLimit = DB_POOL_MAX`.
- TLS (when `DB_SSL=true`): `rejectUnauthorized: true`, `verifyIdentity: true`, minimum TLSv1.2, optional CA from `DB_SSL_CA` (PEM text or file path).
- Read-modify-write operations use locking reads (`SELECT … FOR UPDATE`, single table, plain `FOR UPDATE`) so that they behave correctly on TiDB, where plain reads inside a transaction use the start snapshot.

## 4.4 Error model

| Situation | Status | Body |
|---|---|---|
| Malformed JSON | 400 | `{ success:false, message:"Invalid JSON body", requestId }` |
| Body over the limit | 413 | `{ success:false, message:"Request body too large", requestId }` |
| zod validation failure | 400 | `{ success:false, message:"Validation failed", errors:[{field,message}], requestId }` |
| Application error (`AppError`) | as raised | `{ success:false, message, code, requestId, errors? }` |
| Unknown route | 404 | `{ success:false, message:"Not found", requestId }` |
| Unexpected error | 500 | `{ success:false, message:"Internal server error", requestId }` |

Unexpected errors are logged by `safeError`, which keeps the error class, code and stack frames only. Messages are not logged, because they could contain data.

Admin request schemas are strict: unknown fields are rejected and reported as `"Unknown field"`, without echoing the key. The public enquiry schema strips unknown fields instead, so older clients keep working.

## 4.5 Logging

- `pino` JSON logs to stdout. Level from `LOG_LEVEL` (default `info`).
- The HTTP logger records method, path (no query string), status, duration and request ID.
- Redacted keys: `authorization`, `cookie`, `x-csrf-token`, `set-cookie`, request `body`, `password*`, `DB_PASSWORD`, `DB_MIGRATION_PASSWORD`, `apiKey`, `mobile`, `email`, `name`, `full_name`, `fullName`, `subject`, `message`.
- Rate-limit events log an HMAC hash of the IP (per-process key), never the IP itself.
- Knex logging is reduced to labels only.

## 4.6 Background jobs

| Job | Interval | Behaviour |
|---|---|---|
| Session sweeper (`jobs/sessionSweeper.js`) | 60 s | Marks expired sessions as revoked. It never deletes rows |
| SMS outbox sweeper (`jobs/smsOutboxSweeper.js`) | 60 s | Marks rows stuck in `sending` for more than 5 min as `failed/unknown_outcome`, then dispatches `pending` rows (batch of 50). With SMS disabled, pending rows are recorded as `skipped/sms_disabled` |

Both jobs run inside the single API process. They are one reason the API must run as exactly one instance.

## 4.7 Process lifecycle (`src/server.js`, `src/lib/lifecycle.js`)

```mermaid
stateDiagram-v2
    [*] --> LoadConfig: node src/server.js
    LoadConfig --> Exit1: invalid environment (variable names listed, never values)
    LoadConfig --> DbCheck
    DbCheck --> Exit1: SELECT 1 fails
    DbCheck --> Listening: listen on HOST:PORT, start jobs
    Listening --> ShuttingDown: SIGTERM / SIGINT
    ShuttingDown --> Exit0: server closed, jobs stopped, SMS drained, pool ended
    ShuttingDown --> Exit1: still running after 10 s
    Listening --> Exit1: uncaughtException / unhandledRejection (logged safely)
```

- `keepAliveTimeout` 65 000 ms; `headersTimeout` 66 000 ms.
- In production, when `HOST` is unset, the server listens on `127.0.0.1` only.

## 4.8 Fixed configuration values (`src/config/security.js`)

These are constants, not environment variables. Changing one is a design decision.

| Area | Value |
|---|---|
| Session idle timeout | 30 min |
| Session absolute lifetime | 8 h |
| Session activity refresh | at most once per 60 s |
| Session sweeper interval | 60 s |
| SMS sending | **disabled** (`sendingEnabled: false`) |
| SMS cap | 3 attempts per mobile per 24 h |
| SMS stuck-sending timeout | 5 min |
| Public enquiry limit | 5 per 10 min per IP |
| Admin login limit | 10 per 15 min per IP |
| Admin API limit | 300 per 15 min per session |
| CSV export limit | 10 per hour per user |
| Account lockout | 5 failures for an account from one source IP → that account locked **for that IP** for 15 min; 20 failures for an account from all IPs → account locked for 15 min (20 needs approval, A4) |
| Password length | 12–128 characters |
| Body limits | public 16 kB, admin 50 kB |
