# First Advisor Group Company – Technical Documentation

This folder holds the technical documentation for the First Advisor Group Company website and its enquiry management API. It is written for import into Confluence: one Markdown file per Confluence page.

| | |
|---|---|
| Repository | `dnyanesh121/advisor-group-company` |
| Documented branch | `fix/app-level-blockers` |
| Documented commit | `3353a37` (`3353a3737e384ba7ebe33efb46c8c57c0a729872`) |
| Baseline (`main`) | `35035b4` |
| Documentation date | 2026-12-12 |
| Status | Application code complete and tested; **AWS deployment prepared and rehearsed locally, not deployed** |
| Update | 2026-12-12: pages 1, 4, 6, 7, 9, 10, 11, 13, 14, 15, 16 updated for the AWS-readiness changes (lockout, API CSP, ARN, `check:config`, `deploy/aws`, new workflows, least-privilege grants). They are committed together with the frontend content changes on the integration branch |

## How this documentation was produced

Every technical statement was checked against the source code at commit `3353a37`. Where the repository could not confirm a fact (for example production settings held in Render, Netlify or TiDB Cloud), the page says so explicitly. Section [Verification notes](#verification-notes) lists those items.

The documentation contains no passwords, tokens, API keys or database credentials. Placeholders such as `<choose-a-local-password>` mark values each operator supplies.

## Documentation index

| # | Page | Summary |
|---|---|---|
| 1 | [Project Overview](01-project-overview.md) | Purpose, scope, current state, completed work and pending work |
| 2 | [System Architecture](02-system-architecture.md) | Components, data flows and current versus planned hosting |
| 3 | [Technology Stack](03-technology-stack.md) | Languages, frameworks, libraries and exact versions |
| 4 | [Backend Architecture](04-backend-architecture.md) | Module layout, request pipelines, background jobs and lifecycle |
| 5 | [REST API Documentation](05-rest-api.md) | Every endpoint, method, permission, request and response |
| 6 | [Database Schema and Relationships](06-database-schema.md) | 13 tables, 16 foreign keys, indexes, migrations and reference data |
| 7 | [Admin Authentication and Authorization](07-admin-auth-authorization.md) | Login, sessions, CSRF, roles, permissions and company scope |
| 8 | [Enquiry Management Workflow](08-enquiry-workflow.md) | Submission, triage, assignment, notes, SMS outbox and CSV export |
| 9 | [Security Implementation](09-security.md) | Controls by threat, headers, logging and data protection |
| 10 | [Testing and QA Report](10-testing-qa.md) | Test suites, coverage, verified results and known test limits |
| 11 | [CI/CD – GitHub Actions](11-ci-cd.md) | The workflows, what they check and current results |
| 12 | [Local Development Setup](12-local-development-setup.md) | Windows PowerShell setup for backend and frontend |
| 13 | [Environment Variables Configuration](13-environment-variables.md) | Every variable, its validation and production rules |
| 14 | [AWS Deployment Architecture and Guide](14-aws-deployment-guide.md) | EC2 + nginx + systemd with TiDB Cloud retained: prepared files, resources, flow (**not deployed**) |
| 15 | [Production Deployment and Rollback Plan](15-production-deployment-rollback.md) | Release, cutover, verification and rollback procedures |
| 16 | [Known Issues and Pending Decisions](16-known-issues-pending-decisions.md) | Open items, owners and recommendations |

## Suggested Confluence page hierarchy

```text
First Advisor Group Company (space home)  ← README.md
├── 1. Project Overview
├── Architecture
│   ├── 2. System Architecture
│   ├── 3. Technology Stack
│   └── 4. Backend Architecture
├── API and Data
│   ├── 5. REST API Documentation
│   └── 6. Database Schema and Relationships
├── Business Workflows and Security
│   ├── 7. Admin Authentication and Authorization
│   ├── 8. Enquiry Management Workflow
│   └── 9. Security Implementation
├── Quality and Delivery
│   ├── 10. Testing and QA Report
│   └── 11. CI/CD – GitHub Actions
├── Developer Guides
│   ├── 12. Local Development Setup
│   └── 13. Environment Variables Configuration
├── Operations (AWS – planned)
│   ├── 14. AWS Deployment Architecture and Guide
│   └── 15. Production Deployment and Rollback Plan
└── 16. Known Issues and Pending Decisions
```

Import tips:

- Confluence Cloud renders Mermaid diagrams only with a Mermaid app or macro. Without one, paste each `mermaid` block into a Mermaid macro, or export it as an image from <https://mermaid.live>.
- Keep page titles identical to the index above so cross-page links can be re-pointed easily.
- Mark pages 14 and 15 with a "Planned – not deployed" status label until the AWS deployment is complete.

## Related documents in the repository

These existing documents go deeper on specific topics. They were used as secondary sources and cross-checked against the code.

| Document | Topic |
|---|---|
| `backend-mysql/README.md` | Backend summary, status table, fixed values |
| `backend-mysql/docs/openapi.json` | OpenAPI 3.1 contract (kept in step with the code by `tests/unit/openapi.test.js`) |
| `backend-mysql/docs/LOCAL_DEVELOPMENT.md` | Local setup (bash-first) |
| `backend-mysql/docs/DEPLOYMENT_AWS.md` | AWS EC2 deployment guide for the API (database stays on TiDB Cloud; no RDS). Page 14 summarises it |
| `backend-mysql/docs/database/DATABASE-DESIGN.md` | Normalisation and index analysis |
| `backend-mysql/docs/database/TIDB-PRODUCTION.md` | TiDB differences and read-only production checks |
| `backend-mysql/docs/database/ER-Diagram.mmd` | Full ER diagram |
| `backend-mysql/docs/STAFF_CSV_EXPORT.md` | Staff guide for the PowerShell CSV export helper |

## Verification notes

Items that **could not be verified from the repository**, or where repository documents disagree with the code or with the project owner's current decisions:

| # | Item | Status |
|---|---|---|
| V1 | Production frontend URL `https://advisor-group-company.netlify.app` | Provided by the project owner. Not present in the repository. |
| V2 | Production API URL `https://advisor-group-mysql-api.onrender.com` | Present in `frontend/public/_headers` and frontend tests. Render service settings are not in the repository (no `render.yaml`). |
| V3 | Production environment variable values on Render and Netlify (`TRUST_PROXY`, `HOST`, `DB_PORT`, `VITE_API_URL`, and so on) | Not in the repository. Cannot be verified here. |
| V4 | TiDB Cloud cluster version, plan, backup schedule, IP access list and actual `fa_app` grants | Not in the repository. `TIDB-PRODUCTION.md` records the production TiDB version as unconfirmed. |
| V5 | Whether migration `20261207000001` has been applied to production | Unknown. `TIDB-PRODUCTION.md` records the state before it. |
| V6 | Database direction | `backend-mysql/README.md` and `DEPLOYMENT_AWS.md` describe Amazon RDS for MySQL 8.4 as the intended future database. The project owner has since decided to **retain TiDB Cloud**. These pages follow the owner's decision. **Resolved 2026-12-12:** the repository documents now say TiDB Cloud stays. |
| V7 | `backend-mysql/docs/LOCAL_DEVELOPMENT.md` is partly out of date | It lists three migrations (there are four) and its Form 2 example sends `"email":""`, which the API now rejects (email is required). Page 12 uses the current behaviour. **Resolved 2026-12-12.** |
| V8 | Local integration database name `fa_integration_test` | Provided by the project owner. Any name ending in `_test` is accepted by the test guard. |
| V9 | Who operates the Render, Netlify and TiDB Cloud accounts | Not recorded in the repository. |
| V10 | `DEPLOYMENT_AWS.md` is partly out of date | §4.1 says Node keep-alive stays at its 5 s default, but `src/server.js` sets 65 s / 66 s. §7.2 expects 3 migrations; there are 4. Pages 14 and 16 (D2, D3) use the code. **Resolved 2026-12-12:** the guide was rewritten. |
| V11 | TiDB Cloud port `4000`, TiDB Cloud backup features, PrivateLink availability | General TiDB Cloud platform knowledge, not stated in the repository. Marked "confirm in the TiDB Cloud console" on pages 13 and 14. |
| V12 | Test results (592/592 backend, 30/30 frontend, 0 high vulnerabilities) | Taken from the GitHub Actions runs on `3353a37` and local runs during the readiness audit. Not re-run while writing these pages. |
| V13 | `apiCsp.js` CRLF handling | Present in the code at `3353a37` and checked manually; no automated test covers CRLF specifically. |
| V14 | Branch protection on `main`, Render deploy trigger, Netlify build settings | Not visible from the repository. |

### Validation performed on these pages

- Every environment variable name, error code (`UPPER_CASE`), JSON field (`camelCase`), permission, audit action and table/column name used in these pages was checked automatically against the source tree at `3353a37`. The only name not found in the source is `fa_integration_test` (V8).
- All endpoints were compared with the route definitions in `src/routes/` and `src/modules/*/routes.js`.
- All 18 Mermaid diagrams were parsed and rendered with Mermaid 11.
- gitleaks 8.21.2 found no secrets in this folder. The only e-mail addresses used are `@example.com` placeholders.
