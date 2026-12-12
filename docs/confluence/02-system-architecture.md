# 2. System Architecture

| | |
|---|---|
| Documented commit | `3353a37` |
| Page status | Current architecture: verified. AWS architecture: **planned, not deployed** (see page 14) |

## 2.1 Current production architecture

```mermaid
flowchart LR
    V[Website visitor<br/>browser] -->|HTTPS| N[Netlify<br/>React SPA<br/>static files + _headers]
    V -->|"HTTPS POST /api/contact<br/>(CORS allow-list, CSP connect-src)"| R[Render<br/>Node.js 22 / Express 5<br/>backend-mysql]
    S[Staff<br/>API client or<br/>export-enquiries.ps1] -->|"HTTPS /api/v1/admin/*<br/>session cookie + CSRF token"| R
    R -->|"TLS, mysql2 pool<br/>verifyIdentity"| T[(TiDB Cloud<br/>advisor_group_company)]
    R -.->|"HTTPS (disabled in code)"| F[Fast2SMS]
```

| Element | Role | Verified from |
|---|---|---|
| Netlify | Serves the built SPA, `_headers` (security headers, CSP) and `_redirects` (SPA fallback) | `frontend/public/_headers`, `_redirects` |
| Render | Runs `backend-mysql` | Render URL in `_headers` (service configuration not in repository) |
| TiDB Cloud | Production database, MySQL-compatible | `TIDB-PRODUCTION.md` |
| Fast2SMS | SMS provider; integration present but switched off | `src/modules/sms/fast2sms.js`, `src/config/security.js` |

## 2.2 Component view

```mermaid
flowchart TB
    subgraph Frontend [frontend/ – React SPA]
        Pages[pages/*.jsx<br/>11 routes] --> Forms[Contactus.jsx<br/>ContactUs/Getintouch.jsx]
        Forms --> Val[lib/enquiryValidation.js]
        Forms --> Api[lib/enquiryApi.js<br/>axios, VITE_API_URL]
    end
    subgraph Backend [backend-mysql/ – Express app]
        Pub[routes/public.js<br/>POST /api/contact] --> Sub[enquiries/submission.js]
        Adm[routes/admin.js<br/>/api/v1/admin] --> Mods[auth · enquiries · admin-users<br/>businesses · audit]
        Jobs[jobs/<br/>session sweeper · SMS outbox sweeper]
        Sub --> SMS[sms/ outbox]
    end
    Api -->|JSON over HTTPS| Pub
    Backend --> DB[(MySQL 8 / TiDB<br/>13 tables)]
```

## 2.3 Enquiry submission flow

```mermaid
sequenceDiagram
    participant B as Browser (website form)
    participant A as API (Express)
    participant D as Database
    B->>B: Client-side validation (enquiryValidation.js)
    B->>A: OPTIONS /api/contact (CORS preflight)
    A-->>B: 204 (allowed origin) or 403
    B->>A: POST /api/contact (JSON ≤ 16 kB)
    A->>A: CORS check → rate limit (5/10 min/IP) → JSON only → zod validation
    A->>D: BEGIN, resolve interest → business, INSERT enquiry, INSERT sms_notifications row, COMMIT
    A-->>B: 201 { success, data: { id, createdAt } }
    Note over A: SMS dispatch happens after the response<br/>(currently recorded as skipped / sms_disabled)
```

## 2.4 Admin request flow

```mermaid
sequenceDiagram
    participant C as Staff client
    participant A as Admin router
    participant D as Database
    C->>A: POST /api/v1/admin/auth/login
    A->>D: verify argon2id hash, create session (SHA-256 of token stored)
    A-->>C: Set-Cookie (HttpOnly, SameSite=Strict) + csrfToken
    C->>A: PATCH /api/v1/admin/enquiries/:id (cookie + X-CSRF-Token)
    A->>D: session lookup, permissions and company scope (every request)
    A->>D: transaction: locking read, update, audit row
    A-->>C: 200 updated enquiry
```

## 2.5 Planned AWS architecture (not deployed)

The project owner's decision is to keep **Netlify** for the frontend and **TiDB Cloud** for the database, and to move only the API from Render to **AWS EC2**. Nothing in this section exists yet.

```mermaid
flowchart LR
    V[Visitor] -->|HTTPS| N[Netlify SPA]
    V -->|HTTPS :443| E
    S[Staff] -->|HTTPS :443| E
    subgraph AWS [AWS region = TiDB Cloud region]
        E[EC2 Ubuntu<br/>nginx :443 → 127.0.0.1:5000<br/>systemd: node src/server.js]
    end
    E -->|"TLS, TCP 4000<br/>(IP allow-list or PrivateLink)"| T[(TiDB Cloud)]
    E -.-> CW[CloudWatch<br/>logs and alarms]
```

Details, prerequisites and the checklist are on page 14.

## 2.6 Architectural constraints

| Constraint | Reason | Source |
|---|---|---|
| Exactly one Node process | Rate limits use the in-memory store of `express-rate-limit` | `src/middlewares/rateLimiters.js` |
| API listens on `127.0.0.1` in production when `HOST` is unset | Reachable only through a local reverse proxy | `src/config/env.js` |
| `TRUST_PROXY` must equal the number of proxy hops | Per-IP rate limits depend on the correct client IP | `src/app.js` |
| Database TLS with hostname verification in production | `DB_SSL=true` is mandatory; `verifyIdentity: true` | `src/config/env.js`, `src/config/database.js` |
| `VITE_API_URL` fixed at build time | Vite embeds it in the bundle; the CSP build step reads it | `frontend/src/lib/enquiryApi.js`, `frontend/config/apiCsp.js` |
