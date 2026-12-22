# 1. Project Overview

| | |
|---|---|
| Repository | `dnyanesh121/advisor-group-company` |
| Documented commit | `3353a37` on branch `fix/app-level-blockers` |
| Page status | Verified against source code |

## 1.1 Purpose

First Advisor Group Company operates several financial-services businesses. The project consists of:

1. A **public marketing website** that presents the group and its businesses and collects customer enquiries through two contact forms.
2. An **enquiry management API** that stores those enquiries and lets authorised staff review, assign, classify, annotate and export them, with every change audited.

There is **no admin web interface**. Staff use the admin REST API directly, or the Windows PowerShell export helper `backend-mysql/scripts/export-enquiries.ps1` for CSV downloads.

## 1.2 Businesses

The six businesses are seeded by migration `20261205000002_reference_data.js`. Their names must exactly match the values the website forms send.

| Sort | Slug | Name (exact, case-sensitive) |
|---|---|---|
| 1 | `group-of-companies` | Group of Companies |
| 2 | `insurance` | Insurance |
| 3 | `mutual-funds` | Mutual Funds |
| 4 | `loans` | Loans |
| 5 | `real-estate` | Real Estate |
| 6 | `web-digital` | Web and Digital |

The `Contactus.jsx` form offers five of these as "Interested in" choices. *Group of Companies* is not offered on the form; enquiries without an interest are stored as **Unassigned**.

## 1.3 Repository structure

| Path | Contents |
|---|---|
| `frontend/` | React 19 + Vite 8 single-page website, deployed on Netlify |
| `backend-mysql/` | Node.js 22 + Express 5 API with MySQL 8 / TiDB, deployed on Render |
| `backend-mysql/src/` | Application source |
| `backend-mysql/src/db/migrations/` | Four Knex migrations (schema and reference data) |
| `backend-mysql/tests/` | Jest unit, API and integration tests |
| `backend-mysql/docs/` | OpenAPI contract, design and operations documents |
| `backend-mysql/scripts/` | Admin creation, guarded rollback, staff CSV export helper, local examples |
| `.github/workflows/` | `backend-mysql-ci`, `frontend-ci`, `secret-scan` |

The legacy MongoDB backend has been **retired and removed** from the repository. Its hosting and database were deleted (`backend-mysql/README.md`). Rolling back to it is not possible.

## 1.4 Current production state

| Component | Hosting | Source of truth |
|---|---|---|
| Website | Netlify, `https://advisor-group-company.netlify.app` | URL provided by the project owner |
| Enquiry API | Render, `https://advisor-group-mysql-api.onrender.com` | `frontend/public/_headers` |
| Database | TiDB Cloud (MySQL-compatible), database `advisor_group_company` | `backend-mysql/docs/database/TIDB-PRODUCTION.md` |
| SMS | Fast2SMS integration built but **switched off in code** | `SECURITY.sms.sendingEnabled = false` in `src/config/security.js` |

## 1.5 Completed work

| Area | Status | Evidence |
|---|---|---|
| Public enquiry API (`POST /api/contact`, alias `POST /api/v1/enquiries`) | Complete | `src/routes/public.js` |
| Admin API: login, sessions, CSRF, RBAC, company scope | Complete | `src/routes/admin.js`, `src/middlewares/session.js` |
| Enquiry management: list, detail, status, assignment, classification, notes, soft delete | Complete | `src/modules/enquiries/` |
| Admin users, company grants and businesses management | Complete | `src/modules/admin-users/`, `src/modules/businesses/` |
| Audit log with API access | Complete | `src/modules/audit/` |
| CSV export with formula-injection defence and audit trail, including incomplete downloads | Complete | `src/modules/enquiries/export.js` |
| Durable SMS outbox (disabled by design) | Complete | `src/modules/sms/` |
| TiDB and MySQL 8 compatibility (locking reads, migrations) | Complete | `tests/unit/sqlCompat.test.js`; `TIDB-PRODUCTION.md` §6 |
| Health check with database timeout; load-balancer-safe keep-alive | Complete | `src/app.js`, `src/server.js` |
| Frontend CSP that follows `VITE_API_URL` at build time | Complete | `frontend/config/apiCsp.js` |
| CI for backend, frontend and secret scanning | Complete; all passing on `3353a37` | Page 11 |

## 1.6 Pending work

| Area | Status | Details |
|---|---|---|
| AWS deployment (EC2, nginx, HTTPS) | **Prepared, not deployed:** configuration, scripts, CI and runbooks ready and rehearsed locally; no AWS resources exist | Page 14 |
| Production database verification (grants, migration state, backups) | Pending | Page 16, items I3–I5 |
| AMFI ARN on the public website | Placeholder removed; the business must supply the number | Page 16, item A2 |
| FAQ answers on the service pages | **Done:** no placeholder text left | Page 16, item A15 |
| Handling of enquiries assigned to a deactivated admin | Product decision pending (the deactivation audit row now counts them) | Page 16, item A1 |
| Branch protection on `main` | **Enabled** with the two required checks (2026-12-22) | Page 16, item I8 |
| Merge of `fix/app-level-blockers` into `main` | **Done** (`main` contains it) | Page 15 |

## 1.7 Key design decisions (from the code)

| Decision | Implementation |
|---|---|
| Fresh database start; no MongoDB import | Migration `20261206000001` drops the `legacy_mongo_id` column |
| Enquiries never hard-deleted | `DELETE /enquiries/:id` sets `deleted_at` |
| Admin users never hard-deleted | `DELETE /users/:id` deactivates and revokes sessions |
| `GET /api/contact` always returns 401 | `src/legacy/contact.routes.js` |
| Security values are code constants, not environment variables | `src/config/security.js` |
| One Node process per deployment | Rate limits are held in process memory (`express-rate-limit` default store) |
