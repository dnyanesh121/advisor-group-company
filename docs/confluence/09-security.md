# 9. Security Implementation

| | |
|---|---|
| Documented commit | `3353a37`; §9.3 updated for Helmet 9 (`c72d012`, 2026-12-19) |
| Scope | Controls implemented in code and CI. Infrastructure controls for AWS are planned only (page 14) |

## 9.1 Control summary

| Area | Control | Where |
|---|---|---|
| Transport (DB) | TLS required in production; certificate and hostname verified; TLS 1.2 minimum | `src/config/env.js`, `src/config/database.js` |
| Transport (web) | HSTS and `upgrade-insecure-requests` on the website; `__Host-` cookie requires HTTPS | `frontend/public/_headers`, `src/config/env.js` |
| Authentication | Server-side sessions, argon2id, lockout, uniform failure response | Page 7 |
| CSRF | Per-session token in `X-CSRF-Token`, constant-time compare; `SameSite=Strict` | `src/middlewares/session.js` |
| CORS | Exact-origin allow-lists; https-only in production; admin list empty | `src/middlewares/publicCors.js`, `session.js` |
| Authorization | Role permissions plus company scope in SQL; 404 for out-of-scope | `src/modules/auth/access.js`, repositories |
| Input validation | zod schemas; strict (admin) or stripping (public); length in code points; no control characters | `src/lib/validation.js`, `submission.js` |
| SQL injection | Parameterised queries only; `LIKE` wildcards escaped; dynamic SQL only from fixed fragments | Repositories |
| Mass assignment | Strict admin schemas reject unknown fields | `src/lib/validation.js` |
| Abuse | Rate limits: public 5/10 min/IP, login 10/15 min/IP, admin 300/15 min/session, export 10/h/user | `src/middlewares/rateLimiters.js` |
| Body size | 16 kB public, 50 kB admin | `src/config/security.js` |
| Headers (API) | helmet; CSP `default-src 'none'; frame-ancestors 'none'`; `x-powered-by` off | `src/app.js` |
| Headers (website) | CSP, X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy, COOP, HSTS | `frontend/public/_headers` |
| Output | No PII in public responses; generic 500; validation never echoes unknown keys | `errorHandler.js`, `validation.js` |
| CSV | Formula-injection defence, `Cache-Control: no-store`, export audited | `src/lib/csv.js`, `export.js` |
| Logging | Redaction of credentials and PII; path without query; IP hashed for rate-limit logs; safe error serialisation | `src/lib/logger.js`, middlewares |
| Audit | Append-only audit log of security and data changes | Page 7 §7.9 |
| Secrets | No secrets in code; `.env` loaded only outside production; config errors list names only | `src/config/env.js` |
| SMS | Disabled master switch; per-mobile 24 h cap; API key never logged | `src/config/security.js`, `src/modules/sms/` |
| Network exposure | API binds to `127.0.0.1` in production unless `HOST` is set | `src/config/env.js` |
| Supply chain | Lockfiles, `npm ci`, `npm audit --audit-level=high` in CI | Page 11 |
| Secret scanning | gitleaks on every push and PR | `.github/workflows/secret-scan.yml` |

## 9.2 Website security headers (`frontend/public/_headers`)

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com;
  font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:;
  connect-src 'self' https://advisor-group-mysql-api.onrender.com;
  frame-src https://maps.google.com https://www.google.com; frame-ancestors 'none'; base-uri 'self';
  form-action 'self'; object-src 'none'; worker-src 'none'; manifest-src 'self'; upgrade-insecure-requests
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), browsing-topics=()
Cross-Origin-Opener-Policy: same-origin
Strict-Transport-Security: max-age=31536000
```

(The CSP is a single line in the file; it is wrapped here for readability.)

**Build-time CSP update.** The Vite plugin `frontend/config/apiCsp.js` runs only during `vite build`. It adds the origin of `VITE_API_URL` to `connect-src` in `dist/_headers`. This keeps the CSP correct when the API moves (for example to AWS) without editing `public/_headers` by hand. It preserves LF or CRLF line endings (CRLF handling added in `3353a37`; verified manually, not by a dedicated test). CI checks that a build with the Render URL leaves `dist/_headers` identical to `public/_headers`.

## 9.3 API response headers

helmet 9 (9.0.0 since PR #18; the response headers are byte-identical to helmet 8.3.0, checked locally and on the live API) with an exact CSP (helmet's default directives no longer merged in; A3 fixed by the AWS-readiness work): `default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'`, plus `X-Frame-Options: DENY`, HSTS, `X-Content-Type-Options: nosniff`; `X-Powered-By` off. Because the API serves only JSON and CSV, nothing may be loaded or framed. The exact headers are asserted in `tests/api/app.test.js`. nginx on AWS deliberately adds no security headers, so they are not duplicated.

## 9.4 Proxy and client IP

- `app.set('trust proxy', TRUST_PROXY)`: the number of trusted proxy hops (0–10, default 0).
- The per-IP rate limits and the IP stored in audit and login records depend on this being correct.
- Planned AWS setup (one nginx hop that **overwrites** `X-Forwarded-For` with `$remote_addr`): `TRUST_PROXY=1`. This must not be changed on Render without a measurement.
- `PROXY_DIAGNOSTICS` (temporary, off by default) logs only the *shape* of the proxy chain on admin login, never IP addresses. It is to be removed after the measurement (A6).

## 9.5 Sensitive data handling

| Data | Handling |
|---|---|
| Customer name, mobile, email, subject, message | Stored in `enquiries`; redacted from logs; never in audit `changes`; returned only to authorised, in-scope staff |
| Passwords | argon2id hashes only; never logged; hidden prompt in scripts |
| Session token | Only its SHA-256 is stored; cookie is HttpOnly |
| CSRF token | Stored in the session row; redacted header in logs |
| IP addresses | Stored as `VARBINARY(16)` in sessions, login attempts and audit; HMAC-hashed in rate-limit logs |
| Database and SMS credentials | Environment only; redacted keys in the logger; never printed by configuration errors |

## 9.6 Known security gaps and follow-ups

The full list, with owners and decisions, is on page 16. In summary:

| ID | Item |
|---|---|
| A3 | **Fixed**: exact API CSP without helmet's merged defaults |
| A4 | **Fixed**: per-source lock (5) plus account-wide lock (20 failures, 15 min; approved by the owner on 2026-12-12) |
| A5 | No data-retention policy or job |
| A6 | Remove the temporary `proxyDiagnostics` middleware after the AWS proxy chain is verified; `npm run check:config` warns if it is enabled |
| I4 | An old MongoDB credential exists in Git history (legacy `backend/.env`, `MONGO_URI`); it must be confirmed revoked, and history scanning is report-only until then. Note: gitleaks' default rules do not flag this file, so a clean scan does not close I4 |
| I1 | `TRUST_PROXY` and nginx `X-Forwarded-For` handling must match on AWS: **prepared** (`deploy/aws/nginx/fa-api.conf` replaces the header with `$remote_addr`, `TRUST_PROXY=1`; checked by `tests/unit/deployConfig.test.js` and a live proxy test). Verify after go-live |
| – | Rate limits use in-memory storage: the API must run as a single instance |
