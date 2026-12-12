# 3. Technology Stack

| | |
|---|---|
| Documented commit | `3353a37` |
| Version source | `package.json` ranges and the exact versions resolved in each `package-lock.json` |

## 3.1 Runtime and platforms

| Layer | Technology | Version | Notes |
|---|---|---|---|
| Backend runtime | Node.js | 22.x | `engines: ">=22 <23"`; `.nvmrc` = `22`; CI uses Node 22 |
| Frontend runtime | Node.js (build only) | 22 in CI | The site is static after the build |
| Database (production) | TiDB Cloud | not confirmed | `TIDB-PRODUCTION.md` §4.1: version not yet confirmed |
| Database (development, tests, CI) | MySQL | 8.0 | CI uses the `mysql:8.0` Docker image |
| Compatibility tested | TiDB | v8.5.1 and v8.5.3 (local Docker) | `TIDB-PRODUCTION.md` §6; local test runs |
| Frontend hosting | Netlify | – | `_headers`, `_redirects` |
| Backend hosting (current) | Render | – | Configuration not in the repository |
| Backend hosting (planned) | AWS EC2, Ubuntu, nginx, systemd | – | Page 14 |

## 3.2 Backend dependencies (`backend-mysql/`)

| Package | Resolved version | Purpose |
|---|---|---|
| `express` | 5.3.0 | HTTP framework |
| `mysql2` | 3.26.1 | MySQL/TiDB driver (promise pool) |
| `knex` | 3.3.0 | Schema migrations only (queries use `mysql2` directly) |
| `zod` | 4.6.7 | Environment and request validation |
| `pino` | 10.4.0 | Structured JSON logging with redaction |
| `helmet` | 8.3.0 | Security response headers |
| `express-rate-limit` | 8.7.5 | Rate limiting (in-memory store) |
| `argon2` | 0.45.2 | Password hashing (argon2id; native module) |
| `@zxcvbn-ts/language-common` | 4.2.0 | Common-password dictionary for the password policy |

Development dependencies:

| Package | Resolved version | Purpose |
|---|---|---|
| `jest` | 30.5.2 | Test runner and coverage |
| `supertest` | 7.3.2 | HTTP assertions |

Module system: CommonJS (`"type": "commonjs"`).

## 3.3 Frontend dependencies (`frontend/`)

| Package | Resolved version | Purpose |
|---|---|---|
| `react` / `react-dom` | 19.3.0 | UI library |
| `react-router-dom` | 7.18.7 | Client-side routing (`BrowserRouter`) |
| `axios` | 1.20.0 | HTTP client for the enquiry API |

Development dependencies:

| Package | Resolved version | Purpose |
|---|---|---|
| `vite` | 8.3.4 | Dev server and production build |
| `@vitejs/plugin-react` | 6.1.2 | React support for Vite |
| `oxlint` | 1.87.0 | Linter (`npm run lint`) |

Frontend tests use Node's built-in test runner (`node --test`); there is no extra test framework. Module system: ES modules (`"type": "module"`).

## 3.4 External services

| Service | Use | State |
|---|---|---|
| TiDB Cloud | Production database | Active |
| Render | API hosting | Active |
| Netlify | Website hosting | Active |
| Fast2SMS (`https://www.fast2sms.com/dev/bulkV2`) | Enquiry acknowledgement SMS | **Disabled in code** |
| Google Fonts, Google Maps embed | Website fonts and map | Allowed in the website CSP |
| GitHub Actions | CI | Active |
| gitleaks 8.21.2 | Secret scanning in CI | Active |

## 3.5 Tooling and scripts

### Backend `npm` scripts

| Script | Command | Purpose |
|---|---|---|
| `start` | `node src/server.js` | Start the API |
| `dev` | `node --watch src/server.js` | Start with automatic restart |
| `migrate` | `knex --knexfile knexfile.js migrate:latest` | Apply migrations |
| `migrate:status` | `knex --knexfile knexfile.js migrate:list` | List applied and pending migrations |
| `migrate:rollback` | `node scripts/migrate-rollback.js` | Guarded rollback of one batch |
| `test` | `jest --selectProjects unit api` | Unit and API tests (no database) |
| `test:integration` | `jest --selectProjects integration --runInBand` | Integration tests (disposable database) |
| `test:ci` | `jest --runInBand --coverage` | Everything, with the coverage gate |
| `admin:create` | `node scripts/create-admin.js` | Create the first `super_admin` interactively |

### Frontend `npm` scripts

| Script | Command |
|---|---|
| `dev` | `vite` |
| `build` | `vite build` |
| `lint` | `oxlint` |
| `test` | `node --test` |
| `preview` | `vite preview` |
