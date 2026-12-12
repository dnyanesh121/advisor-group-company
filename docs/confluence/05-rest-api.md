# 5. REST API Documentation

| | |
|---|---|
| Documented commit | `3353a37` |
| Machine-readable spec | `backend-mysql/docs/openapi.json` (checked by `tests/unit/openapi.test.js`) |
| Current base URL | `https://advisor-group-mysql-api.onrender.com` (Render) |
| Local base URL | `http://localhost:5000` |

> All examples use placeholder data. Never paste real customer data, passwords, session cookies or CSRF tokens into Confluence.

## 5.1 Conventions

- **Content type.** Request bodies must be `application/json`. Any other type returns `415 Content-Type must be application/json`.
- **Envelope.** Success responses are `{ "success": true, "data": … }`, with `meta` added for paged lists. Errors are `{ "success": false, "message": …, "code"?: …, "errors"?: [{ "field", "message" }], "requestId": … }`.
- **Request ID.** Every response carries `X-Request-Id`. A client may send its own value, a valid UUID; any other value is replaced.
- **Identifiers.** Enquiries and users are addressed by UUID (`public_id`); businesses by slug. Internal numeric IDs are never exposed, except note IDs, which are returned as strings.
- **Timestamps.** ISO 8601 UTC (for example `2026-12-12T09:30:00.000Z`).
- **Rate-limit headers.** `RateLimit` and `RateLimit-Policy` (IETF draft 7). A 429 response also carries `Retry-After`.

## 5.2 Endpoint summary

### Public and service endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/` | None | Liveness text `Backend Running` |
| GET | `/health` | None | Database health check |
| POST | `/api/contact` | None (CORS allow-list) | Submit a website enquiry (used by the website) |
| POST | `/api/v1/enquiries` | None (CORS allow-list) | Versioned alias of `/api/contact`; same handler and same rate-limit bucket |
| OPTIONS | `/api/contact`, `/api/v1/enquiries` | None | CORS preflight |
| GET | `/api/contact` | – | Closed legacy listing: always `401 Authentication required` |

### Admin endpoints (`/api/v1/admin`)

All admin endpoints except login need a valid session cookie. Requests other than GET also need the `X-CSRF-Token` header.

| Method | Path | Permission | Purpose |
|---|---|---|---|
| POST | `/auth/login` | – (10 / 15 min / IP) | Sign in |
| GET | `/auth/me` | Session | Current user, permissions, businesses, CSRF token |
| POST | `/auth/logout` | Session | Sign out this session |
| POST | `/auth/logout-all` | Session | Sign out every session of this user |
| POST | `/auth/change-password` | Session | Change password; revokes other sessions |
| GET | `/enquiries` | `enquiries.read` | Paged, filtered list |
| GET | `/enquiries/export` | `enquiries.export` (10 / h / user) | CSV download |
| GET | `/enquiries/:id` | `enquiries.read` | Detail |
| PATCH | `/enquiries/:id` | `enquiries.update` and/or `enquiries.classify` | Change status, assignee or business |
| DELETE | `/enquiries/:id` | `enquiries.delete` | Soft delete |
| GET | `/enquiries/:id/notes` | `enquiries.read` | List notes |
| POST | `/enquiries/:id/notes` | `enquiries.update` | Add a note |
| POST | `/enquiries/:id/sms/retry` | `enquiries.update` | Queue a manual SMS retry |
| GET | `/assignees?business=` | `enquiries.update` | Users who may be assigned |
| GET | `/users` | `users.manage` | List admin users |
| POST | `/users` | `users.manage` | Create a user with a temporary password |
| GET | `/users/:id` | `users.manage` | User detail |
| PATCH | `/users/:id` | `users.manage` | Change name, role or active flag |
| DELETE | `/users/:id` | `users.manage` | Deactivate (never a hard delete) |
| PUT | `/users/:id/businesses` | `users.manage` | Replace company grants |
| GET | `/businesses` | Session | Businesses visible to the caller |
| POST | `/businesses` | `businesses.manage` | Create a business |
| PATCH | `/businesses/:slug` | `businesses.manage` | Update a business |
| GET | `/audit-logs` | `audit.read` | Paged audit log |

## 5.3 Service endpoints

### `GET /health`

| Outcome | Status | Body |
|---|---|---|
| Database answered `SELECT 1` within 3 s | 200 | `{ "status": "ok", "db": "ok" }` |
| Error or timeout | 503 | `{ "status": "error", "db": "unavailable" }` |

```powershell
Invoke-RestMethod -Uri "http://localhost:5000/health"
```

## 5.4 Public enquiry submission

### `POST /api/contact` (alias `POST /api/v1/enquiries`)

**Pipeline:** CORS → rate limit → JSON only → 16 kB limit → validation → one transaction.

**CORS behaviour (`publicCors`):**

| Request | Result |
|---|---|
| No `Origin` header (server-to-server, curl) | Allowed |
| `Origin` in `CORS_PUBLIC_ORIGINS` | Allowed; origin echoed in `Access-Control-Allow-Origin` |
| Any other `Origin` | 403 `ORIGIN_NOT_ALLOWED` |
| Preflight for a method other than POST | 403 `METHOD_NOT_ALLOWED` |
| Valid preflight | 204, `Access-Control-Allow-Headers: Content-Type`, `Access-Control-Max-Age: 600` |

**Body fields:**

| Field | Required | Rules |
|---|---|---|
| `name` | Yes | Trimmed; 2–100 characters (Unicode code points); no control characters |
| `mobile` | Yes | Exactly 10 digits; not one repeated digit (for example `0000000000`); no spaces or `+91` |
| `email` | Yes | Trimmed and lower-cased; at most 254; HTML5 email format |
| `interest` | No | Empty or absent → Unassigned. Otherwise must exactly match an **active business name** (case-sensitive), for example `Insurance`, `Mutual Funds`, `Loans`, `Real Estate`, `Web and Digital` |
| `subject` | No | At most 150; empty becomes `null` |
| `message` | Yes | Trimmed; 1–2000 characters |
| any other field | – | Silently removed |

**Example request (PowerShell):**

```powershell
$body = @{
  name     = "Test Visitor"
  mobile   = "9876543210"
  email    = "visitor@example.com"
  interest = "Insurance"
  subject  = "Policy question"
  message  = "Please call me about term insurance."
} | ConvertTo-Json

Invoke-RestMethod -Method Post -Uri "http://localhost:5000/api/contact" `
  -ContentType "application/json" -Body $body
```

**Example request (curl.exe):**

```powershell
curl.exe -i -X POST "http://localhost:5000/api/contact" `
  -H "Content-Type: application/json" `
  --data '{\"name\":\"Test Visitor\",\"mobile\":\"9876543210\",\"email\":\"visitor@example.com\",\"message\":\"Hello\"}'
```

**201 Created:**

```json
{
  "success": true,
  "data": { "id": "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "createdAt": "2026-12-12T09:30:00.000Z" }
}
```

The response never echoes the submitted personal data.

**Error responses:**

| Status | When | Example body |
|---|---|---|
| 400 | Validation failure | `{ "success": false, "message": "Validation failed", "errors": [ { "field": "mobile", "message": "Mobile must be exactly 10 digits" } ], "requestId": "…" }` |
| 400 | Unknown `interest` | `errors: [ { "field": "interest", "message": "Unknown interest" } ]`, `code: "VALIDATION"` |
| 400 | Malformed JSON | `Invalid JSON body` |
| 403 | Origin not allowed | `code: "ORIGIN_NOT_ALLOWED"` |
| 413 | Body over 16 kB | `Request body too large` |
| 415 | Not JSON | `Content-Type must be application/json` |
| 429 | More than 5 per 10 min from one IP | `Too many enquiries from your network. Please try again in a few minutes or call 1800-890-9195.` |
| 500 | Unexpected error | `Internal server error` |

Validation messages used by the backend (and mirrored by the website): `Name is required`, `Name must be at least 2 characters`, `Control characters are not allowed`, `Mobile is required`, `Mobile must be exactly 10 digits`, `Enter a valid mobile number`, `Email is required`, `Enter a valid email address`, `Message is required`, `Must be a string`, `Must be at most N characters`.

## 5.5 Admin authentication

### Session and CSRF handling for clients

1. `POST /auth/login`. The response sets the session cookie (default name `__Host-fa_admin_sid`; `HttpOnly`, `SameSite=Strict`, `Path=/`, `Secure` for `__Host-` names, 8 h maximum age) and returns `csrfToken`.
2. Send the cookie with every request. For POST, PATCH, PUT and DELETE, also send `X-CSRF-Token: <csrfToken>`.
3. If `mustChangePassword` is `true`, only `GET /auth/me`, `POST /auth/change-password` and `POST /auth/logout` are allowed until the password is changed.

> The `__Host-` cookie needs HTTPS. For plain-HTTP local work, set `SESSION_COOKIE_NAME=fa_admin_sid` (see page 12).

### `POST /auth/login`

Request:

```json
{ "email": "admin@example.com", "password": "<password>" }
```

200 response:

```json
{
  "success": true,
  "data": {
    "user": { "id": "<uuid>", "email": "admin@example.com", "name": "Example Admin", "role": "admin", "mustChangePassword": false },
    "permissions": ["enquiries.export", "enquiries.read", "enquiries.update"],
    "businesses": [ { "slug": "insurance", "name": "Insurance" } ],
    "csrfToken": "<token>"
  }
}
```

The order of the `permissions` array is not guaranteed.

| Status | Code | When |
|---|---|---|
| 401 | `INVALID_CREDENTIALS` | Wrong password, unknown, inactive or locked account (all give the same answer) |
| 429 | – | More than 10 attempts in 15 min from one IP: `Too many login attempts. Please try again later.` |

PowerShell session example (local development, `SESSION_COOKIE_NAME=fa_admin_sid`):

```powershell
$api = "http://localhost:5000/api/v1/admin"
$cred = Get-Credential -Message "Admin login"
$loginBody = @{ email = $cred.UserName; password = $cred.GetNetworkCredential().Password } | ConvertTo-Json
$login = Invoke-RestMethod -Method Post -Uri "$api/auth/login" -ContentType "application/json" `
  -Body $loginBody -SessionVariable s
$loginBody = $null
$csrf = $login.data.csrfToken

# Authenticated GET
Invoke-RestMethod -Uri "$api/enquiries?page=1&limit=20&status=new" -WebSession $s

# Authenticated PATCH (CSRF header required)
Invoke-RestMethod -Method Patch -Uri "$api/enquiries/<enquiry-uuid>" -WebSession $s `
  -Headers @{ "X-CSRF-Token" = $csrf } -ContentType "application/json" `
  -Body (@{ statusCode = "in_progress" } | ConvertTo-Json)
```

### Other auth endpoints

| Endpoint | Body | Success | Notes |
|---|---|---|---|
| `GET /auth/me` | – | Same `data` shape as login | – |
| `POST /auth/logout` | `{}` | `{ "success": true }`, cookie cleared | Audit `auth.logout` |
| `POST /auth/logout-all` | `{}` | `{ "success": true }`, cookie cleared | Revokes every session of the user; audit `auth.logout_all` |
| `POST /auth/change-password` | `{ "currentPassword", "newPassword" }` | `{ "success": true }` | 400 `INVALID_CURRENT_PASSWORD`; 400 `PASSWORD_POLICY` with field errors. Other sessions are revoked |

### Common admin errors

| Status | Code | Meaning |
|---|---|---|
| 401 | – | `Authentication required` (no or invalid or expired session) |
| 403 | `ORIGIN_NOT_ALLOWED` | `Origin` header present and not in `CORS_ADMIN_ORIGINS` (empty in this phase) |
| 403 | `CSRF_INVALID` | Missing or wrong `X-CSRF-Token` on a non-GET request |
| 403 | `PASSWORD_CHANGE_REQUIRED` | Temporary password must be changed first |
| 403 | `FORBIDDEN` | `Insufficient permissions` |
| 404 | `NOT_FOUND` / – | Record not found **or outside the caller's company scope** |
| 415 | – | Body is not JSON |
| 429 | – | 300 requests per 15 min per session exceeded |

## 5.6 Enquiries

### `GET /enquiries`

| Query | Type | Default | Notes |
|---|---|---|---|
| `page` | integer ≥ 1 | 1 | |
| `limit` | 1–100 | 20 | |
| `status` | `new` \| `in_progress` \| `closed` \| `spam` | – | |
| `business` | slug or `unassigned` | – | `unassigned` returns rows only for super_admin |
| `assignedTo` | user UUID | – | |
| `from`, `to` | ISO date-time with offset, or `YYYY-MM-DD` | – | A date-only value covers the whole day in IST (UTC+05:30) |
| `q` | 1–100 characters | – | Searches name, mobile, email, subject and message (`LIKE`, wildcards escaped) |
| `sort` | `createdAt:desc` \| `createdAt:asc` | `createdAt:desc` | |

Unknown query parameters are rejected (400). Soft-deleted enquiries are never returned.

200 response:

```json
{
  "success": true,
  "data": [
    {
      "id": "<uuid>",
      "name": "Test Visitor",
      "mobile": "9876543210",
      "email": "visitor@example.com",
      "subject": "Policy question",
      "message": "Please call me about term insurance.",
      "business": { "slug": "insurance", "name": "Insurance" },
      "status": "new",
      "assignedTo": null,
      "latestSms": { "status": "skipped", "reason": "sms_disabled" },
      "createdAt": "2026-12-12T09:30:00.000Z",
      "updatedAt": "2026-12-12T09:30:00.000Z"
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1 }
}
```

### `GET /enquiries/:id`

Returns one enquiry in the same shape. 404 `Enquiry not found` when the enquiry is missing, deleted or outside the caller's scope. An out-of-scope access also writes a `scope.denied` audit row.

### `PATCH /enquiries/:id`

| Field | Type | Permission |
|---|---|---|
| `statusCode` | `new` \| `in_progress` \| `closed` \| `spam` | `enquiries.update` |
| `assignedAdminId` | user UUID or `null` | `enquiries.update` |
| `businessSlug` | active business slug or `null` (Unassigned) | `enquiries.classify` |

At least one field is required. Returns 200 with the updated enquiry.

| Status | Code / message | When |
|---|---|---|
| 400 | `Unknown business` (field `businessSlug`) | Slug does not exist or is inactive |
| 400 | `Unknown user` (field `assignedAdminId`) | UUID does not exist |
| 409 | `ASSIGNEE_SCOPE_CONFLICT` | Assignee is inactive, lacks `enquiries.update`, or has no access to the (new) business; or reclassification would leave the current assignee without access (send `assignedAdminId` in the same request) |

Audit actions: `enquiry.status_changed`, `enquiry.classified`, `enquiry.assigned` (one per actual change, each with `from`/`to`).

### `DELETE /enquiries/:id`

Soft delete: sets `deleted_at`. Response `{ "success": true }`. Audit `enquiry.soft_deleted`. There is no restore API.

### Notes

`GET /enquiries/:id/notes` → `[{ "id": "12", "note": "...", "author": { "id": "<uuid>", "name": "..." }, "createdAt": "..." }]` (oldest first).

`POST /enquiries/:id/notes`, body `{ "note": "Called the customer" }` (1–2000 characters after trimming) → 201 `{ "id", "note", "createdAt" }`. Audit `enquiry.note_added`.

### `POST /enquiries/:id/sms/retry`

Body: `{ "acknowledgeDuplicateRisk": true }` (optional). Success: 202 `{ "success": true, "data": { "status": "pending" } }`. Audit `sms.retry_requested`.

| 409 code | Meaning |
|---|---|
| `SMS_DISABLED` | SMS sending is switched off or not configured. **This is the current production behaviour** |
| `SMS_RETRY_IN_PROGRESS` | A pending or sending attempt exists |
| `SMS_ALREADY_SENT` | An attempt was already sent |
| `SMS_RETRY_NOT_ALLOWED` | The latest attempt is not `failed` or `skipped/daily_cap` |
| `SMS_OUTCOME_UNKNOWN` | Latest is `failed/unknown_outcome`; resend with `acknowledgeDuplicateRisk: true` |
| `SMS_DAILY_LIMIT` | Three attempts for this mobile in the last 24 h |

### `GET /enquiries/export`

Same filters as the list (no `page` or `limit`). Rate limit: 10 per hour per user.

Response headers: `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="enquiries-<business|all>-YYYY-MM-DD.csv"`, `Cache-Control: no-store`.

Columns: `Enquiry ID, Created At (UTC), Business, Status, Name, Mobile, Email, Subject, Message, Assignee, Latest SMS Status`. The file has a UTF-8 BOM and CRLF line endings, and every cell is quoted. Formula-injection defence: a cell is prefixed with `'` when it starts with tab, CR or LF, or when its first visible character (after leading whitespace, control, zero-width or bidi characters) is `=`, `+`, `-`, `@` or a full-width form of these.

Staff helper (Windows): `backend-mysql/scripts/export-enquiries.ps1`. Guide: `backend-mysql/docs/STAFF_CSV_EXPORT.md`.

```powershell
.\scripts\export-enquiries.ps1 -ApiUrl "https://<api-host>" -From 2026-12-01 -To 2026-12-12 -Business insurance -OutputFolder "$HOME\Documents"
```

## 5.7 Assignees

`GET /assignees?business=<slug|unassigned>` (required) → `[{ "id": "<uuid>", "name": "..." }]`. The list holds active users whose role has `enquiries.update` and who can access that business; only super_admins for `unassigned`. Non-super_admins get `[]` for businesses outside their scope and for `unassigned`.

## 5.8 Users

| Endpoint | Body | Response |
|---|---|---|
| `GET /users` | – | Array of users |
| `POST /users` | `{ "email", "name", "role": "super_admin"\|"admin"\|"viewer", "temporaryPassword", "businesses": ["insurance"] }` | 201 user |
| `GET /users/:id` | – | User |
| `PATCH /users/:id` | `{ "name"?, "role"?, "isActive"? }` (at least one) | User |
| `DELETE /users/:id` | – | Deactivated user |
| `PUT /users/:id/businesses` | `{ "businesses": ["insurance","loans"] }` (at most 50) | User |

User shape:

```json
{ "id": "<uuid>", "email": "staff@example.com", "name": "Staff Member", "role": "admin", "isActive": true,
  "mustChangePassword": true, "businesses": [ { "slug": "insurance", "name": "Insurance" } ],
  "lastLoginAt": null, "createdAt": "2026-12-12T09:30:00.000Z" }
```

Errors: 409 `EMAIL_EXISTS`; 400 when a `super_admin` is given businesses (super_admins see everything); 409 `SELF_MODIFICATION_FORBIDDEN` (own role change or self-deactivation); 404 `User not found`; 400 `VALIDATION` with field `temporaryPassword` for a weak temporary password, or field `businesses` for an unknown slug.

Side effects: a role change or deactivation revokes the user's sessions; promotion to super_admin clears grants. Audit actions: `user.created`, `user.updated`, `user.deactivated`, `user.grants_changed`.

## 5.9 Businesses

| Endpoint | Body | Response |
|---|---|---|
| `GET /businesses` | – | Businesses in the caller's scope |
| `POST /businesses` | `{ "slug", "name", "sortOrder"?: 0, "isActive"?: true }` | 201 business |
| `PATCH /businesses/:slug` | `{ "name"?, "sortOrder"?, "isActive"? }` | Business |

Shape: `{ "slug": "insurance", "name": "Insurance", "isActive": true, "sortOrder": 2 }`. 409 `BUSINESS_EXISTS` on a duplicate slug or name. Audit actions `business.created`, `business.updated`.

> A business **name** is also the value the website sends as `interest`. Renaming or deactivating a business changes which website submissions are accepted (see page 8).

## 5.10 Audit logs

`GET /audit-logs`. Query: `page`, `limit`, `action` (pattern `word.word`), `entityType`, `entityId`, `from`, `to`.

```json
{
  "success": true,
  "data": [
    { "id": "101", "action": "enquiry.status_changed", "entityType": "enquiry", "entityId": "<uuid>",
      "changes": { "from": "new", "to": "in_progress" }, "admin": { "id": "<uuid>", "name": "Example Admin" },
      "requestId": "<uuid>", "createdAt": "2026-12-12T09:31:00.000Z" }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1 }
}
```
