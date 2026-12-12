# 7. Admin Authentication and Authorization

| | |
|---|---|
| Documented commit | `3353a37` |
| Code | `src/modules/auth/` (`service.js`, `sessions.js`, `access.js`, `routes.js`), `src/middlewares/session.js`, `src/lib/password.js`, `src/modules/admin-users/` |
| Admin user interface | **None in this repository.** Staff use the API directly (for example through `scripts/export-enquiries.ps1`) |

## 7.1 Overview

The admin API uses **server-side sessions** stored in `admin_sessions`, an **HttpOnly cookie**, and a **per-session CSRF token**. There are no JWTs or API keys. Authorization is **role-based** (three roles, eight permissions) and is combined with a **company scope**: the businesses a user may see.

## 7.2 Login flow

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Login limiter (10/15 min/IP)
    participant S as Auth service
    participant D as Database
    C->>L: POST /api/v1/admin/auth/login {email, password}
    L->>S: within limit
    S->>D: count recent failures for this email from this IP (login_attempts)
    S->>D: SELECT user by lower-cased email
    alt unknown, inactive, locked for this IP (5 failures) or account locked
        S->>S: dummy argon2 verify (equal timing)
        S->>D: login_attempts row + audit auth.login_failed (reason)
        S-->>C: 401 INVALID_CREDENTIALS
    else wrong password
        S->>D: failed_login_count+1 (FOR UPDATE), 20th failure → locked_until = now+15 min (audit auth.locked, scope account)
        S->>D: 5th failure from this IP → audit auth.locked (scope source)
        S-->>C: 401 INVALID_CREDENTIALS
    else correct
        S->>D: reset counter, last_login_at, rehash if parameters changed
        S->>D: INSERT admin_sessions (SHA-256 of token, CSRF in data)
        S->>D: login_attempts + audit auth.login_success
        S-->>C: 200 profile + csrfToken, Set-Cookie
    end
```

Failure reasons recorded in the audit log: `unknown_account`, `inactive`, `source_locked`, `locked`, `wrong_password`. The HTTP response is the same for all of them: `401 Invalid email or password`.

**Lockout (changed by the AWS-readiness work, item A4).** Before, 5 wrong passwords from anywhere locked the account for 15 minutes, so anyone who knew an admin's email could keep that admin locked out. Now:

| Counter | Threshold | Effect | Resets |
|---|---|---|---|
| Per account **and source IP** (from `login_attempts`, failures since the last success from that IP) | 5 in 15 min | That account is refused **from that IP** for 15 min; the real admin elsewhere can still log in | 15 min, or a successful login from that IP |
| Per account, all sources (`failed_login_count`) | 20 consecutive | Account locked everywhere for 15 min (`locked_until`) | 15 min, or a successful login |

Unknown e-mail addresses are blocked per source in the same way, so the response does not reveal whether an account exists. The value 20 (with a 15-minute lock) was approved by the owner on 2026-12-12 (A4). The per-source check relies on correct client IPs (`TRUST_PROXY`, page 9).

## 7.3 Passwords

| Aspect | Implementation |
|---|---|
| Hashing | argon2id, memory 19 456 KiB, time cost 2, parallelism 1 |
| Rehash | On successful login when the stored hash uses other parameters |
| Length | 12–128 characters |
| Common passwords | Rejected using the `@zxcvbn-ts/language-common` list (also with trailing digits or symbols removed), and single-character repeats |
| Email | Must not equal the email, or contain its local part (when the local part has 4 or more characters) |
| Temporary password | Users created through `POST /users` get `password_changed_at = NULL`, which means `mustChangePassword: true` |
| First super_admin | `npm run admin:create` prompts for email, name and password (hidden) and creates a `super_admin` with a permanent password |
| Change | `POST /auth/change-password`: verifies the current password, applies the policy, revokes all other sessions, audit `auth.password_changed` |

## 7.4 Sessions

| Property | Value |
|---|---|
| Token | 32 random bytes, base64url, sent only in the cookie |
| Stored | `admin_sessions.id` = SHA-256 hex of the token (the raw token is never stored) |
| CSRF token | Random value in `admin_sessions.data`; returned by login and `/auth/me` |
| Idle timeout | 30 min |
| Absolute lifetime | 8 h from login |
| Activity update | At most once per minute |
| Clock | Database clock (`NOW(3)`), so application server time does not matter |
| Revocation | Logout, logout-all, password change, role change, deactivation |
| Clean-up | Sweeper every 60 s marks expired sessions revoked (rows are kept) |
| Every request | User, role, permissions and business grants are reloaded from the database |

### Cookie

| Attribute | Value |
|---|---|
| Name | `SESSION_COOKIE_NAME`, default `__Host-fa_admin_sid` (required prefix in production) |
| `HttpOnly` | Yes |
| `SameSite` | `Strict` |
| `Path` | `/` |
| `Secure` | Yes when the name starts with `__Host-` |
| `Max-Age` | 8 h |

### CSRF and origin protection

- Every request other than GET, HEAD or OPTIONS must send `X-CSRF-Token`. It is compared in constant time (SHA-256 digests compared with `crypto.timingSafeEqual`). A mismatch returns 403 `CSRF_INVALID`.
- `originCheck`: a request **with** an `Origin` header must match `CORS_ADMIN_ORIGINS`. That list is empty in this phase, so browser calls from any website are rejected (403 `ORIGIN_NOT_ALLOWED`). Requests without `Origin` (PowerShell, curl) are allowed.
- `SameSite=Strict` adds a further layer.

## 7.5 Roles and permissions

| Permission | Description (from reference data) | super_admin | admin | viewer |
|---|---|:-:|:-:|:-:|
| `enquiries.read` | View enquiries and notes | ✔ | ✔ | ✔ |
| `enquiries.update` | Change status/assignee, add notes, request SMS retry | ✔ | ✔ | |
| `enquiries.delete` | Soft-delete enquiries | ✔ | | |
| `enquiries.export` | Export enquiries to CSV | ✔ | ✔ | |
| `enquiries.classify` | Set or change an enquiry business, handle Unassigned | ✔ | | |
| `users.manage` | Manage admin users and company grants | ✔ | | |
| `businesses.manage` | Manage businesses | ✔ | | |
| `audit.read` | View audit logs | ✔ | | |

A missing permission returns `403 FORBIDDEN Insufficient permissions`.

## 7.6 Company scope

```mermaid
flowchart TD
    R{Role} -->|super_admin| ALL[All businesses<br/>+ Unassigned enquiries]
    R -->|admin / viewer| G[Only businesses in<br/>admin_business_access]
    G --> X[Never Unassigned]
```

- List, detail, notes, update, delete, export and SMS retry all apply the scope in SQL.
- An enquiry outside the scope returns **404**, not 403, so its existence is not revealed. The attempt is recorded as `scope.denied` in the audit log.
- `GET /businesses` returns only businesses in scope.
- A super_admin cannot hold grants: creating one with `businesses` is rejected, and promotion clears existing grants.

### Assignee eligibility

A user can be assigned to an enquiry only if the user is **active**, their role has **`enquiries.update`**, and they can access the enquiry's business (super_admins: any business). Only super_admins can be assigned to Unassigned enquiries. The rule is checked with locking reads during assignment and reclassification, so a concurrent deactivation or grant change cannot slip through.

> Deactivating a user does **not** unassign their open enquiries (pending decision A1, page 16).

## 7.7 Temporary-password gate

When `mustChangePassword` is `true`, only these routes work:

- `GET /auth/me`
- `POST /auth/change-password`
- `POST /auth/logout`

Everything else returns `403 PASSWORD_CHANGE_REQUIRED`.

## 7.8 User management rules

| Action | Rule |
|---|---|
| Create | Unique email (409 `EMAIL_EXISTS`); temporary password must pass the policy; grants must be existing slugs |
| Change own role or deactivate self | 409 `SELF_MODIFICATION_FORBIDDEN` |
| Role change | Revokes the user's sessions; audit `user.updated` |
| Deactivate (PATCH `isActive:false` or DELETE) | Revokes sessions; audit `user.deactivated`; row kept |
| Grants (`PUT /users/:id/businesses`) | Replaces the set; audit `user.grants_changed` with `from`/`to` |

## 7.9 Audit actions (complete list from the code)

`auth.login_success`, `auth.login_failed`, `auth.locked`, `auth.logout`, `auth.logout_all`, `auth.password_changed`, `user.created`, `user.updated`, `user.deactivated`, `user.grants_changed`, `business.created`, `business.updated`, `enquiry.status_changed`, `enquiry.classified`, `enquiry.assigned`, `enquiry.note_added`, `enquiry.soft_deleted`, `enquiry.exported`, `enquiry.export_incomplete`, `sms.retry_requested`, `scope.denied`.

Audit `changes` hold IDs, codes and counts only. They never contain customer PII, passwords or tokens.
