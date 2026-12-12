# 8. Enquiry Management Workflow

| | |
|---|---|
| Documented commit | `3353a37` |
| Code | Frontend: `frontend/src/components/Contactus.jsx`, `frontend/src/components/ContactUs/Getintouch.jsx`, `frontend/src/lib/enquiryApi.js`, `frontend/src/lib/enquiryValidation.js`. Backend: `src/routes/public.js`, `src/modules/enquiries/`, `src/modules/sms/` |

## 8.1 Entry points on the website

| Form | Used on | Fields sent | `interest` |
|---|---|---|---|
| `Contactus.jsx` | Product pages: Insurance, Mutual Funds, Loans, Real Estate, Web and Digital | name, mobile, email, interest, message | Drop-down: `Insurance`, `Mutual Funds`, `Loans`, `Real Estate`, `Web and Digital`. Pre-selected per page when given; empty allowed |
| `ContactUs/Getintouch.jsx` | Contact Us page | name, email, mobile, subject, message | Not sent → enquiry is **Unassigned** |

Both forms call `submitEnquiry()` in `src/lib/enquiryApi.js`. It posts to `${VITE_API_URL}/api/contact` with a 15-second timeout. It never throws, and it always returns a result object.

## 8.2 End-to-end lifecycle

```mermaid
flowchart TD
    A[Visitor fills form] --> B{Client validation<br/>enquiryValidation.js}
    B -- invalid --> A
    B -- valid --> C[POST /api/contact]
    C --> D{Server checks<br/>CORS · rate limit · JSON · size · zod}
    D -- rejected --> E[Visitor sees safe message<br/>helpline 1800-890-9195]
    D -- accepted --> F[(Transaction:<br/>enquiries row status=new<br/>+ sms_notifications row)]
    F --> G[201 id, createdAt]
    G --> H[Visitor sees success]
    F --> I{interest given?}
    I -- matches active business --> J[business_id set]
    I -- empty --> K[Unassigned<br/>visible to super_admin only]
    J & K --> L[Staff work the enquiry<br/>via admin API]
    L --> M[Assign · add notes · reclassify · status]
    M --> N{Status}
    N --> O[closed / spam: terminal]
    L --> P[Export CSV]
    L --> Q[Soft delete]
```

## 8.3 Validation (client and server)

The client rules in `enquiryValidation.js` mirror the server rules in `submission.js`, so visitors see the same messages before and after submission.

| Field | Rule |
|---|---|
| Name | Required; 2–100 characters; no control characters |
| Mobile | Required; exactly 10 digits; not all the same digit |
| Email | Required; valid email; at most 254 |
| Interest | Optional; must be one of the known business names |
| Subject | Optional; at most 150 |
| Message | Required; at most 2000 |

The server is authoritative. In particular, `interest` is checked against **active** rows in `businesses` by exact, case-sensitive name. If a business is renamed or deactivated in the database, submissions with the old value are rejected with `400 Unknown interest`.

## 8.4 Visitor-facing results (`enquiryApi.js`)

| Result `kind` | Cause | What the visitor sees |
|---|---|---|
| (ok) | 2xx | Success message |
| `config` | `VITE_API_URL` missing or invalid at build time | Generic error (a more detailed message in development) |
| `validation` | 400, or client-side check | Field messages for known fields only |
| `rate_limit` | 429 | Try-again message with the helpline |
| `forbidden` | 403 (for example an origin not allowed) | Generic message with the helpline |
| `too_large` | 413 | "Too long" message |
| `unsupported` / `server` | 415 / 5xx / other | Generic message with the helpline |
| `timeout` | No answer within 15 s | Timeout message |
| `network` | No connection | Network message |

Server messages are never shown verbatim; enquiry data is never logged in the browser.

## 8.5 Statuses

| id | code | Label | Terminal |
|---|---|---|---|
| 1 | `new` | New | No (initial) |
| 2 | `in_progress` | In progress | No |
| 3 | `closed` | Closed | Yes |
| 4 | `spam` | Spam | Yes |

"Terminal" is a flag in reference data. The API does **not** block transitions: any status can be set with `PATCH` by a user holding `enquiries.update`. Each change is audited (`enquiry.status_changed`).

```mermaid
stateDiagram-v2
    [*] --> new: website submission
    new --> in_progress
    new --> closed
    new --> spam
    in_progress --> closed
    in_progress --> spam
    closed --> in_progress: allowed (reopen)
    spam --> new: allowed
    note right of closed: Any status → any status is accepted by the API
```

## 8.6 Staff operations

| Step | Endpoint | Permission |
|---|---|---|
| Find enquiries | `GET /enquiries` (filters: status, business, assignee, date range in IST, text search) | `enquiries.read` |
| Open one | `GET /enquiries/:id` | `enquiries.read` |
| Classify / reclassify an Unassigned enquiry | `PATCH` `businessSlug` | `enquiries.classify` (super_admin) |
| See who can be assigned | `GET /assignees?business=` | `enquiries.update` |
| Assign / unassign | `PATCH` `assignedAdminId` | `enquiries.update` |
| Change status | `PATCH` `statusCode` | `enquiries.update` |
| Add a note | `POST /enquiries/:id/notes` | `enquiries.update` |
| Retry SMS | `POST /enquiries/:id/sms/retry` | `enquiries.update` (currently always 409 `SMS_DISABLED`) |
| Export | `GET /enquiries/export` or `scripts/export-enquiries.ps1` | `enquiries.export` |
| Remove | `DELETE /enquiries/:id` (soft delete; no restore API) | `enquiries.delete` (super_admin) |

Reclassification rule: if moving an enquiry to another business would leave the current assignee without access, the request fails with `409 ASSIGNEE_SCOPE_CONFLICT`, unless the same request also sets a new `assignedAdminId` (or `null`). The API never unassigns silently.

## 8.7 SMS acknowledgement (outbox)

**Current state: SMS sending is disabled in code** (`SECURITY.sms.sendingEnabled = false` in `src/config/security.js`). Every submission still creates an outbox row, recorded as `skipped` / `sms_disabled`. No SMS is sent, even if `FAST2SMS_API_KEY` is set.

Design when enabled (for reference):

```mermaid
sequenceDiagram
    participant API
    participant DB
    participant F as Fast2SMS
    API->>DB: (in submission transaction) INSERT sms_notifications status=pending
    API-->>API: after 201: dispatchSoon(id)
    API->>DB: claim row (pending → sending)
    API->>DB: GET_LOCK('sms:<mobile>'), count attempts in 24 h
    alt 3 or more attempts
        API->>DB: skipped / daily_cap
    else
        API->>DB: mark attempted_at, RELEASE_LOCK
        API->>F: POST bulkV2 (10 s timeout)
        F-->>API: ok / error / timeout
        API->>DB: sent | failed/provider_error | failed/timeout
    end
    Note over API,DB: Sweeper every 60 s: sending > 5 min → failed/unknown_outcome, pending rows dispatched.<br/>Failed rows are never retried automatically.
```

Message template (`src/modules/sms/template.js`):

> Hi {name}, thank you for contacting First Advisors Insurance. Our team will get back to you shortly. For help call 1800-890-9195.

The SMS outcome never affects the enquiry or the HTTP response. Re-enabling SMS is a code change plus a business decision (page 16).

## 8.8 CSV export

```mermaid
sequenceDiagram
    participant U as Staff (PowerShell script or API client)
    participant A as API
    participant D as Database
    U->>A: GET /enquiries/export?from=…&to=…&business=…
    A->>A: permission · validation · 10/h/user limit
    A->>D: START TRANSACTION WITH CONSISTENT SNAPSHOT
    A->>D: COUNT(*) with the same filters
    A->>D: INSERT audit enquiry.exported (filters, rowCount, search text replaced by a flag)
    loop 500-row keyset batches (respecting back-pressure)
        A->>D: SELECT next batch
        A-->>U: CSV rows
    end
    alt client disconnects or error
        A->>D: audit enquiry.export_incomplete (rowCount, rowsWritten, reason)
    end
```

Staff instructions: `backend-mysql/docs/STAFF_CSV_EXPORT.md`. The Windows helper `scripts/export-enquiries.ps1`:

- asks for the password at a hidden prompt;
- requires HTTPS;
- downloads to a `.partial` file first;
- signs out at the end.

## 8.9 Data retention

There is no automatic deletion or anonymisation of enquiries, notes, audit logs, login attempts or revoked sessions. Retention is a pending decision (A5, page 16).
