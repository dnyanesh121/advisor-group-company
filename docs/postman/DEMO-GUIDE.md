# First Advisor Group: backend demo with Postman

This folder (`docs/postman/`) holds everything needed to demonstrate the Node.js + MySQL backend (`backend-mysql/`) from Postman:

| File | What it is |
|---|---|
| `First-Advisor-Group-API-Demo.postman_collection.json` | The collection **First Advisor Group - API Demo** (4 folders, 21 requests, each with a description and automatic checks). Its collection variables: `baseUrl`, `adminEmail`, `adminPassword`, `enquiryId` (plus `cookieName`, `csrfToken`, `previousSessionCookie`, set by scripts). |
| `First-Advisor-Group-Local.postman_environment.json` | A sample environment holding `baseUrl`, `adminEmail`, `adminPassword` (empty, type secret) and `cookieName`, so credentials never have to be typed into the collection itself. |
| `DEMO-GUIDE.md` | This guide. |

> **Run the demo against a local backend and a local demo database only.** The collection has a built-in guard that
> refuses to send requests to the hosted API (`*.onrender.com`) or the website (`*.netlify.app`). Several requests
> create or change data (see [Which requests create or modify data](#which-requests-create-or-modify-data)), and
> production enquiries are real customer data.

---

## 1. Before the demo (prerequisites)

1. **A running local backend** with a migrated local MySQL database: follow `backend-mysql/docs/LOCAL_DEVELOPMENT.md`
   (sections on `.env`, `npm run migrate`, `npm run dev`). Check that `http://localhost:5000/health` returns
   `{"status":"ok","db":"ok"}`.
2. **In the local `backend-mysql/.env`:**
   * `SESSION_COOKIE_NAME=fa_admin_sid` (the default `__Host-…` cookie is HTTPS-only and would not be sent back over
     `http://localhost`, so every admin request would return 401);
   * `CORS_ADMIN_ORIGINS=` (empty) is fine: Postman sends no `Origin` header;
   * leave SMS as it is. SMS sending is switched off in code (`src/config/security.js`) and nothing in this
     collection changes that.
3. **A working admin account in the local database.** This is required: every request in *Enquiry Management*
   and most of *Validation & Security* needs a logged-in session.
   * If your local database has none yet, create the first one yourself with `npm run admin:create` (in `backend-mysql/`) (it asks for email, name and a 12–128 character password at a
     hidden prompt). It creates a **super_admin** whose password does not need changing, which is what the demo needs:
     it can see every company and has `enquiries.read` and `enquiries.update`.
   * A user created through `POST /users` gets a **temporary password** and can only use `/auth/me`,
     `/auth/change-password` and `/auth/logout` until it is changed. Do not use such an account for the demo
     without changing its password first.
   * A company admin (role `admin`) also works if it has access to **Loans**, because the demo enquiry is filed under
     Loans.
4. **Use the Postman desktop app** (or the web app with the desktop agent) so requests reach `localhost`.
5. Never put real customer details into requests. The collection uses fictional data only
   (`Demo Visitor`, `demo.visitor@example.com`, `9000012345`).

## 2. Import into Postman

1. Postman → **Import** → drop both JSON files from this folder (or *Files* → select them) → **Import**.
2. The collection **First Advisor Group - API Demo** appears under *Collections*, and the environment
   **First Advisor Group - Local** under *Environments*.

## 3. Configure the variables

The collection defines the variables it uses as **collection variables**. Credentials should not be stored in the
collection, so put them in the environment, whose values override collection variables of the same name.

Open *Environments* → **First Advisor Group - Local**, fill in the **Current value** column, save, and select it in
the environment picker (top right).

| Variable | Where | Set to | Notes |
|---|---|---|---|
| `baseUrl` | collection (default) and environment | `http://localhost:5000` | Change the port if your `.env` uses another `PORT`. No trailing slash. |
| `adminEmail` | environment | your local admin's email | Not stored in the repository. |
| `adminPassword` | environment | your local admin's password | Type **secret**. Fill only the *Current value* (kept on your machine, never synced or exported with *Initial value*). Avoid `"` and `\` in it, because it is placed inside a JSON body. |
| `cookieName` | collection (default) and environment | `fa_admin_sid` | Must equal `SESSION_COOKIE_NAME` in the backend `.env`. |
| `enquiryId` | collection | leave empty | Filled automatically by **P1** (or **E1**). Do not add it to the environment: an environment value would override the collection value the scripts set. |
| `csrfToken` | collection | leave empty | Filled automatically by **A1**; cleared by **A3**. |
| `previousSessionCookie` | collection | leave empty | Filled by **A1**, used once by **A5** to prove logout is server-side, then cleared. |

If you prefer not to use the environment at all, you can type the credentials into the collection's *Variables* tab,
**Current value** column only. Never put them in *Initial value* or export the collection with them filled in.

How authentication works in Postman: **A1 Admin login** receives the session cookie in `Set-Cookie`; Postman's cookie
jar stores it for `localhost` and sends it on every later request automatically. The login's test script copies
`data.csrfToken` into the collection variable `{{csrfToken}}`, which non-GET admin requests send as the `X-CSRF-Token` header. There is no
`Authorization` header and no Bearer token anywhere: that is how the real API works.

## 4. Running order

Run the requests one by one (click **Send**) in this order. The *Test Results* tab shows whether each response
matched what the API is supposed to do.

| Step | Request | Expected |
|---|---|---|
| 1 | Public Enquiry → **P0 Health check** | 200 `{"status":"ok","db":"ok"}` |
| 2 | Authentication & Sessions → **A1 Admin login** | 200, profile, `csrfToken`; session cookie set |
| 3 | Authentication & Sessions → **A2 Current session (auth/me)** | 200, same profile and CSRF token |
| 4 | Public Enquiry → **P1 Submit a public enquiry** | 201 `{ id, createdAt }`; `enquiryId` saved |
| 5 | Enquiry Management → **E1 List enquiries** | 200 with the new enquiry at the top |
| 6 | Enquiry Management → **E2 Enquiry details** | 200, status `new`, business Loans |
| 7 | Enquiry Management → **E3 Update enquiry status** | 200, status `in_progress` |
| 8 | Enquiry Management → **E4 Add enquiry note** | 201 with the note |
| 9 | Enquiry Management → **E5 List enquiry notes** | 200 with the note and its author |
| 10 | Validation & Security → **V1** to **V9** | 400 / 401 / 403 / 200 as described in each request |
| 11 | Authentication & Sessions → **A3 Logout** | 200 `{ "success": true }` |
| 12 | Authentication & Sessions → **A4 Access after logout** | 401 `Authentication required` |
| 13 | Authentication & Sessions → **A5 Access after logout: replay the old session cookie** | 401 `Authentication required` |

To run the demo a second time, start again at step 2. **P1, V1 and V2 count towards the public rate limit
(5 per 10 minutes per IP)**; if P1 returns 429, wait 10 minutes or restart the local server (limits are kept in memory).
Logins are limited to 10 per 15 minutes per IP.

Please don't use the *Collection Runner* with the folders in their listed order: it would log out (A3) before the
Enquiry Management requests. If you want an automatic run, run the folders one by one in the order above.

## 5. Session expiry and logout, safely

**Logout (live):** steps 11–13. A3 revokes the session in the database; A4 shows the cookie no longer works; A5
replays the exact cookie value captured at login with Postman's cookie jar switched off, as an attacker who copied
the cookie would, and still gets 401. This proves the session is ended on the server, not just forgotten by the client.

**Session expiry:** sessions end after **30 minutes without activity** or **8 hours** after login, whichever comes
first, using the database's clock. Waiting 30 minutes is not practical in a demo, and the timeouts are fixed in code
(`src/config/security.js`). Safe ways to show it:

1. **Show the automated tests (recommended, touches nothing):** in `backend-mysql/`, with the local test database
   configured as in `LOCAL_DEVELOPMENT.md`, run

   ```bash
   npx jest --selectProjects integration tests/integration/auth.test.js -t "timeout"
   ```

   The tests *idle timeout 30 min → 401 and the session is ended (not deleted)* and *absolute timeout 8 h → 401 even
   with recent activity* move a test session's timestamps into the past and check that the next request is refused.
   They run against the separate test database, never the demo or production database.
2. **Explain the mechanism** with `src/modules/auth/sessions.js` (`findSession`) and `src/middlewares/session.js`
   (`requireAuth`): every request checks the idle and absolute limits; an expired session is marked revoked and the
   request gets 401.
3. Optional, local demo database only: log in, wait 31 minutes during other parts of the presentation, then send A2:
   it returns 401.

Do not edit session rows in any shared or production database, and do not change the timeout values for a demo.

## 6. Which requests create or modify data

All of these must only be sent to the local demo database.

| Request | Effect |
|---|---|
| A1 Admin login | Creates a session row, a login-attempt row and an `auth.login_success` audit row. |
| A3 Logout | Marks the session revoked (nothing deleted) and writes an `auth.logout` audit row. |
| P1 Submit a public enquiry | **Creates** an enquiry (status `new`, business Loans) and an SMS outbox row recorded as `skipped` (SMS is disabled; nothing is sent). |
| E3 Update enquiry status | **Changes** the enquiry's status to `in_progress` and writes an `enquiry.status_changed` audit row. |
| E4 Add enquiry note | **Creates** a note and an `enquiry.note_added` audit row (the audit holds the note id, not the text). |
| V4 Login with wrong credentials | Records a failed login attempt for a non-existent address (no account can be locked by it). |
| A2 Current session | Refreshes the session's last-activity time (at most once a minute). |

Everything else is read-only. A request rejected by validation, authentication, CSRF or permissions writes
nothing apart from the login-attempt record above; an access to another company's enquiry would write a
`scope.denied` audit row (not used in this collection). The collection contains **no** DELETE requests, no CSV export,
no SMS retry, and no user or business administration.

## 7. What to tell the audience

**Health check (P0).** Load balancers and monitoring call this. It runs `SELECT 1` against the database and never
reveals error details.

**Public enquiry (P1).** This is what the website's contact forms send. The pipeline is: allowed website origins only →
rate limit (5 per 10 minutes per IP) → JSON only → 16 kB body limit → field validation → one database transaction.
The response returns only an id and a timestamp, never the visitor's details. The enquiry is filed under the
business the visitor chose; with no choice it goes to *Unassigned*, which only super admins see. An SMS
acknowledgement is designed to be sent after the response, but SMS is switched off for now, so the outbox row is
recorded as skipped.

**Admin login and session (A1, A2).** Cookie-based sessions, not tokens in JavaScript: the cookie is HttpOnly
(scripts cannot read it), SameSite=Strict (other sites cannot send it), Secure with the `__Host-` prefix in production.
The database stores only a SHA-256 hash of the cookie value, so a database leak does not leak sessions. Passwords are
hashed with argon2. Failed logins all get the same answer, 5 failures lock the account for 15 minutes, and logins are
rate-limited. Every non-GET admin request also needs the CSRF token from the login response.

**Enquiry list and details (E1, E2).** Role-based permissions plus *company scope*: a company admin only ever sees their
own companies' enquiries, everywhere (list, details, notes, search). Out-of-scope enquiries answer 404, so their
existence is not revealed. Public ids are random UUIDs, so ids cannot be guessed. Soft-deleted enquiries never appear.
Filters, full-text-style search, sorting and pagination are validated strictly.

**Status update and notes (E3, E4, E5).** Each change runs in a transaction that locks the enquiry row, so two staff
members changing the same enquiry at once cannot overwrite each other, and every real change is written to the
audit log with who, when, from and to. A no-op change writes nothing. Notes are internal; their text is not copied
into the audit log.

**Validation & security (V1–V9).**
* V1/V2: the server re-checks every field with the same rules and messages as the website form; invalid input is
  never stored, and an unknown business name is refused rather than guessed.
* V3: everything under `/api/v1/admin` is denied by default without a valid session.
* V4: one generic login failure message, so attackers cannot find out which emails exist.
* V5: without the CSRF token a logged-in browser still cannot be tricked into making changes.
* V6/V7: strict schemas: invalid values and unexpected fields (mass assignment) are rejected as a whole, and error
  messages never echo attacker-supplied field names.
* V8: malformed ids are rejected before any database access.
* V9: SQL injection text is just text: all values are passed to MySQL as bound parameters.

**Logout (A3–A5).** Logout revokes the session in the database; replaying the old cookie fails. Sessions are never
deleted, only marked ended, so the audit history stays complete. Expiry: 30 minutes idle or 8 hours absolute (see
section 5).

## 8. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "Refusing to send: baseUrl points at a hosted/production server" | Intended guard. Set `baseUrl` to your local backend. |
| A1 sends an empty email/password | The environment is not selected, or `adminEmail`/`adminPassword` have no *Current value*. |
| A1 passes but A2 or E1 returns 401 | The cookie was not sent back. Set `SESSION_COOKIE_NAME=fa_admin_sid` in the backend `.env`, restart it, and set `cookieName` to the same value. |
| A1 returns 401 `Invalid email or password` | Wrong `adminEmail` / `adminPassword`, an inactive account, or the account is locked after 5 failures (wait 15 minutes). |
| 403 `PASSWORD_CHANGE_REQUIRED` | The account has a temporary password. Change it first (`POST /api/v1/admin/auth/change-password`) or use the `admin:create` super admin. |
| 403 `CSRF_INVALID` on E3/E4 | `csrfToken` is empty or from an older session. Run A1 again. |
| 403 `ORIGIN_NOT_ALLOWED` | Something added an `Origin` header (for example the Postman web app without the desktop agent). Use the desktop app. |
| E2–E5 return 404 | `enquiryId` belongs to a company your account cannot access, or was deleted. Clear the collection variable `enquiryId` and run P1 again. |
| P1 returns 429 | Public rate limit reached (5 per 10 minutes, invalid submissions included). Wait 10 minutes or restart the local server. |
| V9 total is not 0 | An enquiry in your demo database literally contains `' OR 1=1 --`. The request still demonstrates the point. |
