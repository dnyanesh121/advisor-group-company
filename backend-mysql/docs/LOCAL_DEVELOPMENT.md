# Local development guide (backend-mysql)

How to run the First Advisor Group enquiry API on your own computer with a local
MySQL 8 database. **Everything here is local only:** no cloud service, no production
database, no real customer data, and no real SMS.

Commands are for bash (Linux, macOS, WSL or Git Bash). PowerShell equivalents are given
where they differ. Run them from the `backend-mysql/` folder unless stated otherwise.

* [1. Requirements](#1-requirements)
* [2. MySQL 8: database and least-privilege users](#2-mysql-8-database-and-least-privilege-users)
* [3. Install dependencies](#3-install-dependencies)
* [4. Configure `.env`](#4-configure-env)
* [5. Create the tables (migrations)](#5-create-the-tables-migrations)
* [6. Create the first super_admin](#6-create-the-first-super_admin)
* [7. Start and stop the API](#7-start-and-stop-the-api)
* [8. Test both public enquiry forms](#8-test-both-public-enquiry-forms)
* [9. Admin API: login, CSRF and examples](#9-admin-api-login-csrf-and-examples)
* [10. Running the tests](#10-running-the-tests)
* [11. Troubleshooting](#11-troubleshooting)

## 1. Requirements

| Tool | Version | Notes |
|---|---|---|
| Node.js | **22.x** | `package.json` `engines` is `>=22 <23`; `.nvmrc` holds `22` (`nvm use` / `fnm use`). CI uses Node 22. |
| npm | the one bundled with Node 22 | `npm ci` installs exactly `package-lock.json`. |
| MySQL | **8.0** | Native install or Docker (below). CI tests against `mysql:8.0`. |
| curl | any recent | For the examples. On Windows PowerShell use `curl.exe`, not the `curl` alias. |

## 2. MySQL 8: database and least-privilege users

Three accounts, each with only what it needs:

| Account | Database | Privileges | Used by |
|---|---|---|---|
| `fa_app` | `fa_dev` | `SELECT, INSERT, UPDATE, DELETE` | the API (`npm start` / `npm run dev`) and `npm run admin:create` |
| `fa_migrator` | `fa_dev` | the above + `CREATE, ALTER, DROP, INDEX, REFERENCES` | `npm run migrate` / `migrate:status` / `migrate:rollback` only |
| `fa_test` | `fa_test` | `ALL PRIVILEGES` on `fa_test` only | integration tests, which drop and recreate every table |

Pick your own local passwords. They go only into your git-ignored `.env` / `.env.test`
files (and the prompts below), never into the repository, chat or tickets.

### Option A: MySQL installed on your computer

Connect as an administrator (`mysql -u root -p`), then run (replace each
`<choose-a-local-password>`):

```sql
CREATE DATABASE fa_dev  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE fa_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE USER 'fa_app'@'127.0.0.1'      IDENTIFIED BY '<choose-a-local-password>';
CREATE USER 'fa_migrator'@'127.0.0.1' IDENTIFIED BY '<choose-a-local-password>';
CREATE USER 'fa_test'@'127.0.0.1'     IDENTIFIED BY '<choose-a-local-password>';

GRANT SELECT, INSERT, UPDATE, DELETE ON fa_dev.* TO 'fa_app'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES
  ON fa_dev.* TO 'fa_migrator'@'127.0.0.1';
GRANT ALL PRIVILEGES ON fa_test.* TO 'fa_test'@'127.0.0.1';
```

The accounts are limited to `127.0.0.1`, so use `DB_HOST=127.0.0.1` (not `localhost`,
which some clients turn into a socket connection).

* **utf8mb4** is required: names and messages may contain any Unicode character,
  including emoji. Every table is created as `utf8mb4` / `utf8mb4_0900_ai_ci`, and the
  API connects with `charset: utf8mb4`.
* **SQL mode and time zone** need no server setting: the API sets strict SQL mode and
  UTC (`+00:00`) on every connection (`src/config/database.js`).

### Option B: MySQL in Docker (optional)

```bash
# Root password: typed at a hidden prompt, passed to docker by variable name only.
read -rs -p 'New local MySQL root password: ' MYSQL_ROOT_PASSWORD; echo
export MYSQL_ROOT_PASSWORD
docker run --detach --name fa-mysql-local \
  --publish 127.0.0.1:3306:3306 \
  --env MYSQL_ROOT_PASSWORD \
  --volume fa-mysql-local-data:/var/lib/mysql \
  mysql:8.0
unset MYSQL_ROOT_PASSWORD

# Wait until it answers (about 20-30 s on first start), then open a client inside it:
docker exec -it fa-mysql-local mysql -u root -p
```

Then run the SQL from option A, but replace every `'127.0.0.1'` host with `'%'`:
connections through Docker's port mapping reach MySQL from the Docker network, not
from `127.0.0.1`. The port is published on `127.0.0.1` only, so the database is still
reachable only from your own computer.

Day-to-day: `docker stop fa-mysql-local` / `docker start fa-mysql-local`. The data lives
in the `fa-mysql-local-data` volume; `docker rm -f fa-mysql-local && docker volume rm
fa-mysql-local-data` deletes the container **and all local data**.

## 3. Install dependencies

```bash
nvm use            # or: fnm use (reads .nvmrc); check with: node -v  -> v22.x
npm ci
```

## 4. Configure `.env`

```bash
cp .env.example .env
```

`.env` is git-ignored (`.env` and `.env.*` are ignored; only `.env.example` is tracked).
It is read only when `NODE_ENV` is not `production`, and variables already set in your
shell take precedence over it. Fill it in like this for local development:

```dotenv
NODE_ENV=development
PORT=5000
LOG_LEVEL=info
TRUST_PROXY=0

DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=fa_app
DB_PASSWORD=<your fa_app password>
DB_NAME=fa_dev
DB_SSL=false
DB_SSL_CA=
DB_POOL_MAX=10
DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true

SESSION_COOKIE_NAME=fa_admin_sid
CORS_ADMIN_ORIGINS=
CORS_PUBLIC_ORIGINS=http://localhost:5173

FAST2SMS_API_KEY=

HOST=
DB_MIGRATION_USER=
DB_MIGRATION_PASSWORD=
```

Why these values differ from production:

| Variable | Local value | Reason |
|---|---|---|
| `DB_SSL` / `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | `false` / `true` | A local MySQL has no trusted TLS certificate. MySQL 8's default login method (`caching_sha2_password`) then needs the server's public key, which this flag allows. Production refuses to start unless `DB_SSL=true` and this flag is `false`. |
| `SESSION_COOKIE_NAME` | `fa_admin_sid` | The default `__Host-fa_admin_sid` makes the cookie `Secure` (HTTPS only), so browsers and curl would not send it back over `http://localhost`. Any name without the `__Host-` prefix is sent without `Secure`. Production refuses to start without the `__Host-` prefix. |
| `CORS_PUBLIC_ORIGINS` | `http://localhost:5173` | The Vite dev server's default address. Browsers calling `POST /api/contact` from any other origin get `403 ORIGIN_NOT_ALLOWED`. Exact origins only (`scheme://host[:port]`, no path, no trailing slash), comma-separated. Production requires at least one, `https://` only. |
| `CORS_ADMIN_ORIGINS` | empty | There is no admin web UI yet. Requests without an `Origin` header (curl) are allowed. |
| `TRUST_PROXY` | `0` | Nothing sits in front of the API locally. |
| `HOST` | empty | Listen on all interfaces (the default outside production). Production defaults to `127.0.0.1`. |
| `DB_MIGRATION_USER` / `DB_MIGRATION_PASSWORD` | empty | The migration account is passed only to the migration commands (section 5), so its password is not stored here. If you prefer, put `fa_migrator` and its password here: only migrations use them, never the running API. |
| `FAST2SMS_API_KEY` | empty | **Keep it empty.** SMS sending is currently switched off in code (`SECURITY.sms.sendingEnabled = false` in `src/config/security.js`), so no SMS is sent even with a key and each SMS is recorded as `skipped/sms_disabled`. If SMS is switched back on, a real key would send real SMS to whatever mobile number you type. |

Invalid configuration stops the API at start with a message that lists only the
variable **names**, e.g. `Invalid environment configuration: DB_NAME, DB_PORT`.

Fixed values such as session timeouts, rate limits, the SMS cap and the shutdown time
limit are constants in code (`src/config/security.js`, `src/lib/lifecycle.js`), not
environment variables.

## 5. Create the tables (migrations)

Migrations run as `fa_migrator`, through `DB_MIGRATION_USER` / `DB_MIGRATION_PASSWORD`
(used only by the migration commands). Its password is typed at a hidden prompt and passed
to these commands only, so it is never stored in `.env` or your shell history; all other
settings come from `.env`.

```bash
read -rs -p 'fa_migrator password: ' MIGRATOR_PASSWORD; echo
DB_MIGRATION_USER=fa_migrator DB_MIGRATION_PASSWORD="$MIGRATOR_PASSWORD" npm run migrate
DB_MIGRATION_USER=fa_migrator DB_MIGRATION_PASSWORD="$MIGRATOR_PASSWORD" npm run migrate:status
unset MIGRATOR_PASSWORD
```

PowerShell:

```powershell
$env:DB_MIGRATION_USER = 'fa_migrator'
$env:DB_MIGRATION_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'fa_migrator password' -AsSecureString)).Password
npm run migrate
npm run migrate:status
Remove-Item Env:DB_MIGRATION_USER, Env:DB_MIGRATION_PASSWORD
```

Expected: four migrations applied, none pending:

```
20261205000001_initial_schema.js
20261205000002_reference_data.js
20261206000001_drop_legacy_mongo_id.js
20261207000001_enquiry_required_fields_audit_indexes.js
```

The database then holds 13 tables (plus Knex's two bookkeeping tables), the six
businesses, four statuses and three roles, and **zero** enquiries (fresh start).

> Migration commands require `NODE_ENV` to be set (your `.env` sets `development`); without
> it they refuse to run.
>
> `npm run migrate:rollback` undoes **one batch** (the most recent `npm run migrate`), newest
> migration first. Locally it needs no confirmation, so on a fresh database it undoes all
> four migrations and **drops every table**. Pass the migration account the same way as
> above. To start over locally, either run it once and migrate again, or drop and recreate
> `fa_dev` (section 2). Production safeguards: see "Migration rollback safety" in the README.

## 6. Create the first super_admin

```bash
npm run admin:create
```

It asks for email, full name and a password (12-128 characters) twice, at a hidden
prompt. The password is never passed as an argument and never logged. It refuses to
run if a super_admin already exists; further users are created by a super_admin with
`POST /api/v1/admin/users` (they must change their temporary password at first login).

Use a made-up local address (e.g. `admin@example.com`), not a real person's details.

## 7. Start and stop the API

```bash
npm start          # node src/server.js
npm run dev        # node --watch src/server.js: restarts when a source file changes
```

The API listens on `PORT` (5000) and logs one JSON line per event. Check it:

```bash
curl -i http://localhost:5000/health   # 200 {"status":"ok","db":"ok"}; 503 if MySQL is down
curl -i http://localhost:5000/         # 200 Backend Running
```

At start the API checks the database with `SELECT 1` and exits with code 1 if it
cannot connect (log line `startup failed` with the error class and code only).

`npm run dev` watches the files the server loads, not `.env`: after changing `.env`,
stop and start again.

**Stopping:**

* Press **Ctrl+C** in its terminal (SIGINT), or send SIGTERM: `kill <pid>`, using the
  `"pid"` field of any log line. That is the Node process itself: killing the `npm`
  process instead may leave the server running.
* Shutdown is graceful: it stops the two background jobs (session cleanup, SMS outbox),
  stops accepting connections and lets in-flight requests finish, waits for SMS sends in
  progress, closes the database pool, logs `shutdown complete` and exits with code 0.
* It is **bounded**: if that has not finished within **10 seconds**
  (`SHUTDOWN_TIMEOUT_MS` in `src/lib/lifecycle.js`), it logs
  `graceful shutdown timed out; forcing exit` and exits with code 1.
* A second Ctrl+C during shutdown does not start a second shutdown.
* An unexpected error (an uncaught exception or unhandled promise rejection) is logged
  as `unexpected process error` with the error class, code and stack frames only
  (never its message, which could contain customer data), then the API shuts down the
  same bounded way and exits with code 1.

## 8. Test both public enquiry forms

Both website forms post JSON to `POST /api/contact` (alias `POST /api/v1/enquiries`).
A successful submission returns `201 {"success":true,"data":{"id":"…","createdAt":"…"}}`
and echoes no customer data.

**Rate limit:** 5 submissions per 10 minutes per IP address, shared by both paths;
the 6th gets `429` with a `Retry-After` header. The counter is in memory, so restarting
the API resets it.

### 8.1 Ready-to-run script

With the API running:

```bash
bash scripts/local-enquiry-examples.sh
# other port or origin:
API_URL=http://localhost:5001 ORIGIN=http://localhost:5173 bash scripts/local-enquiry-examples.sh
```

It sends a CORS preflight (expect `204`) and one enquiry shaped like each form
(expect `201` twice). It refuses any API URL that is not `localhost` / `127.0.0.1`.

### 8.2 Form 1: `Contactus.jsx` (name, mobile, email, interest, message)

```bash
curl -i http://localhost:5000/api/contact \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:5173' \
  --data-binary '{"name":"Local Test One","mobile":"9000000001","email":"local.test.one@example.com","interest":"Insurance","message":"Local development test enquiry from form 1."}'
```

`interest` must be empty (Unassigned) or exactly one of `Insurance`, `Mutual Funds`,
`Loans`, `Real Estate`, `Web and Digital` (case-sensitive, the form's dropdown
values). Anything else is `400`.

### 8.3 Form 2: `Getintouch.jsx` (name, email, mobile, subject, message)

```bash
curl -i http://localhost:5000/api/contact \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:5173' \
  --data-binary '{"name":"Local Test Two","email":"local.test.two@example.com","mobile":"9000000002","subject":"Local test subject","message":"Local development test enquiry from form 2."}'
```

This form sends no `interest`, so the enquiry is Unassigned. Name, mobile, email and
message are required (an empty `email` gets `400` "Email is required"); `subject` is
optional, and an empty optional field means "not supplied".

### 8.4 PowerShell

```powershell
$body = '{"name":"Local Test Two","email":"local.test.two@example.com","mobile":"9000000002","subject":"Local test subject","message":"Local development test enquiry from form 2."}'
$body | curl.exe -i http://localhost:5000/api/contact -H "Content-Type: application/json" -H "Origin: http://localhost:5173" --data-binary '@-'
```

### 8.5 Expected rejections (useful checks)

| Request | Result |
|---|---|
| `"mobile":"12345"` | `400` (exactly 10 digits) |
| `"interest":"insurance"` (wrong case) | `400` (unknown interest) |
| Form 2 with `"email":""` | `400` (`Email is required`) |
| `Origin: http://evil.example` | `403 ORIGIN_NOT_ALLOWED` |
| `Content-Type: text/plain` | `415` |
| Body over 16 kB | `413` |
| No `Origin` header (plain curl) | allowed: non-browser clients are not subject to CORS |

### 8.6 From the real website forms in a browser

Run the frontend's Vite dev server (`http://localhost:5173`) alongside the API:

* **Both forms** (`Contactus.jsx` and `ContactUs/Getintouch.jsx`) read `VITE_API_URL`.
  Put `VITE_API_URL=http://localhost:5000` in `frontend/.env.local` (git-ignored), then
  start Vite. Submissions reach your local API.
* Without `VITE_API_URL` (or with an invalid value), enquiry submissions **fail with a
  configuration error**. In development the form shows "Enquiry API is not configured: set
  VITE_API_URL (for example in frontend/.env.local) and restart Vite." There is **no
  fallback** to the live Render backend (`frontend/src/lib/enquiryApi.js`). Restart Vite
  after changing the variable.

## 9. Admin API: login, CSRF and examples

The admin API (`/api/v1/admin/...`) uses a session cookie plus a CSRF token:

* `POST /api/v1/admin/auth/login` sets the session cookie (`SESSION_COOKIE_NAME`,
  `HttpOnly`, `SameSite=Strict`) and returns `data.csrfToken`.
* Every non-GET admin request must send that token in the `X-CSRF-Token` header,
  otherwise `403 CSRF_INVALID`. `GET /api/v1/admin/auth/me` returns it again.
* Sessions expire after 30 minutes idle or 8 hours in total. 10 login attempts per
  15 minutes per IP. 5 wrong passwords for one account from one IP lock that account for
  that IP for 15 minutes; 20 wrong passwords for one account from all IPs together lock the
  account for 15 minutes.

The cookie jar file holds a live session token: keep it out of the repository (the
example uses a temporary file) and delete it afterwards.

```bash
API=http://localhost:5000
JAR="$(mktemp)"
read -r  -p 'Admin email: ' ADMIN_EMAIL
read -rs -p 'Admin password: ' ADMIN_PASSWORD; echo
export ADMIN_EMAIL ADMIN_PASSWORD

# Log in. The JSON body is built by node from the environment, so the password is never
# on a command line. The response (with the CSRF token) is kept in a variable only.
LOGIN="$(node -e 'process.stdout.write(JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }))' \
  | curl -sS -c "$JAR" -H 'Content-Type: application/json' --data-binary @- "$API/api/v1/admin/auth/login")"
unset ADMIN_PASSWORD
CSRF="$(printf '%s' "$LOGIN" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).data.csrfToken))')"

# Who am I (GET: no CSRF header needed)
curl -sS -b "$JAR" "$API/api/v1/admin/auth/me"

# List enquiries (newest first); filters: status, business, assignedTo, from, to, q, sort, page, limit
curl -sS -b "$JAR" "$API/api/v1/admin/enquiries?limit=10"

# Change an enquiry's status (PATCH: CSRF header required). Use an id from the list.
ENQUIRY_ID='<enquiry id from the list>'
curl -sS -b "$JAR" -X PATCH "$API/api/v1/admin/enquiries/$ENQUIRY_ID" \
  -H 'Content-Type: application/json' -H "X-CSRF-Token: $CSRF" \
  --data-binary '{"statusCode":"in_progress"}'

# The same request without the CSRF header is refused: 403 CSRF_INVALID
curl -sS -b "$JAR" -X PATCH "$API/api/v1/admin/enquiries/$ENQUIRY_ID" \
  -H 'Content-Type: application/json' --data-binary '{"statusCode":"closed"}'

# CSV export (super_admin; audited; 10 per hour). The file contains customer data.
curl -sS -b "$JAR" -o enquiries-local.csv "$API/api/v1/admin/enquiries/export?from=2026-01-01T00:00:00Z"

# Log out (POST: CSRF header required), then remove the cookie jar
curl -sS -b "$JAR" -X POST "$API/api/v1/admin/auth/logout" -H "X-CSRF-Token: $CSRF"
rm -f "$JAR"; unset CSRF LOGIN ADMIN_EMAIL
```

Even local CSV exports are customer-data files: delete `enquiries-local.csv` when done.
Every route, body and response is documented in `docs/openapi.json` (OpenAPI 3.1).

## 10. Running the tests

Integration tests need the disposable `fa_test` database from section 2. They drop and
recreate every table, and refuse any `DB_NAME` that does not end in `_test`. Put the
test settings in a git-ignored `.env.test`:

```dotenv
NODE_ENV=test
LOG_LEVEL=silent
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=fa_test
DB_PASSWORD=<your fa_test password>
DB_NAME=fa_test
DB_SSL=false
DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true
SESSION_COOKIE_NAME=fa_admin_sid
```

```bash
npm test                  # unit + API tests (no database)
npm run test:integration  # integration tests against fa_test
npm run test:ci           # everything, with the 80 % coverage gate (what CI runs)
```

Tests never send a real SMS: `FAST2SMS_API_KEY` is removed in the test setup and the
real SMS transport refuses to run when `NODE_ENV=test`.

## 11. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Invalid environment configuration: …` | The listed variables are missing or invalid in `.env`. |
| `startup failed` with `"code":"ECONNREFUSED"` | MySQL is not running, or `DB_HOST` / `DB_PORT` are wrong. |
| `startup failed` with `"code":"ER_ACCESS_DENIED_ERROR"` | Wrong `DB_USER` / `DB_PASSWORD`, or the account's host (`127.0.0.1` vs `%`) does not match how you connect. |
| `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` ("…needs the server's RSA public key…") | Set `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true` (local only). |
| `EADDRINUSE` on port 5000 | Another program uses the port (on macOS often AirPlay Receiver). Set `PORT=5001` and use that port in the examples. |
| `npm run migrate` fails with `CREATE command denied to user 'fa_app'…` | It ran as `fa_app`. Run it as `fa_migrator` (section 5). |
| Browser shows a CORS error | The page's origin is not exactly in `CORS_PUBLIC_ORIGINS` (check port and `http` vs `https`, no trailing slash). Restart the API after editing `.env`. |
| Admin requests return `401` after logging in | The cookie was not sent back: `SESSION_COOKIE_NAME` still starts with `__Host-` over plain HTTP. Use `fa_admin_sid`. |
| `403 PASSWORD_CHANGE_REQUIRED` | The account has a temporary password: `POST /api/v1/admin/auth/change-password` with `currentPassword` and `newPassword` (and the CSRF header). |
| `429` on `/api/contact` | Public rate limit (5 per 10 min per IP). Wait, or restart the API locally. |
