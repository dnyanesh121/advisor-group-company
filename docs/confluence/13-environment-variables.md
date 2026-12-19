# 13. Environment Variables Configuration

| | |
|---|---|
| Documented commit | `3353a37`; §13.1, §13.2 (`DB_HOST`, `CORS_PUBLIC_ORIGINS`, rule 7) and §13.3 updated for `45548bb` |
| Backend schema | `backend-mysql/src/config/env.js` (zod) |
| Backend template | `backend-mysql/.env.example` (placeholders only) |
| Frontend | `VITE_API_URL`, `VITE_SITE_ORIGIN` (build time); deploy workflow variables in §13.3 |

> This page lists variable **names, formats and rules**. It never contains real values for passwords, keys or hosts. Production values live only in the hosting platform's secret settings, and they could not be inspected for this documentation.

## 13.1 Loading rules

- Outside production, `.env` is read from the working directory. Variables already set in the shell take precedence. Migration commands also read `.env`. Integration tests read `.env.test`.
- With `NODE_ENV=production`, **no file is read**: everything must come from the process environment (Render settings today; systemd `EnvironmentFile`s on AWS, planned).
- Empty values are treated as unset.
- Invalid configuration stops the process. The error lists **variable names only**, for example `Invalid environment configuration: DB_NAME, DB_PORT`.
- New: `npm run check:config` validates the configuration without starting the API and prints a summary in which secrets show only as `set`/`not set`; `-- --db` also connects and reports the TLS version. It warns about `TRUST_PROXY=0` or a public `HOST` in production, `PROXY_DIAGNOSTICS=true`, a `DB_HOST` that is not a plain host name (for example a URL or a path; the value is never printed), and migration credentials in the service environment. Warnings do not stop the API. On EC2: `sudo /opt/fa-api/bin/fa-api-run npm run check:config -- --db`.
- Fixed security values (timeouts, limits, SMS switch) are constants in `src/config/security.js`, not variables.

## 13.2 Backend variables

| Variable | Required | Format / allowed | Default | Secret | Production rule |
|---|---|---|---|---|---|
| `NODE_ENV` | No (yes for migrations) | `development` \| `test` \| `production` | `development` | No | Must be `production` |
| `PORT` | No | 1–65535 | `5000` | No | – |
| `HOST` | No | hostname/IP characters | unset (all interfaces); `127.0.0.1` in production | No | Leave unset behind nginx |
| `LOG_LEVEL` | No | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` | `info` | No | `info` recommended |
| `TRUST_PROXY` | No | integer 0–10 (proxy hops) | `0` | No | Must equal the real hop count (planned AWS: `1`). Do not change on Render without measurement |
| `PROXY_DIAGNOSTICS` | No | `true` \| `false` | `false` | No | Keep `false` (temporary feature) |
| `DB_HOST` | **Yes** | non-empty | – | Sensitive | Host name only, no URL. AWS: the Amazon RDS endpoint name exactly (verified against the certificate; no IP or CNAME). Render today: TiDB Cloud endpoint. Startup fails on an unfilled `<...>` placeholder or whitespace (rule 7), and on an IP address when `DB_SSL=true` (certificate name cannot be verified, B11) |
| `DB_PORT` | No | 1–65535 | `3306` | No | AWS (RDS): `3306`. Render today (TiDB Cloud): `4000` |
| `DB_USER` | **Yes** | non-empty | – | Sensitive | Least-privilege application account |
| `DB_PASSWORD` | **Yes** | non-empty | – | **Secret** | Platform secret store only |
| `DB_MIGRATION_USER` | No | non-empty | – | Sensitive | Only in the migration step; both or neither |
| `DB_MIGRATION_PASSWORD` | No | non-empty | – | **Secret** | Only in the migration step; both or neither |
| `DB_NAME` | **Yes** | `^[A-Za-z0-9_]+$` | – | No | `advisor_group_company` (created on RDS by `deploy/aws/sql/db-users.sql`) |
| `DB_SSL` | No | `true` \| `false` | `false` | No | **Must be `true`** (startup fails otherwise) |
| `DB_SSL_CA` | No | PEM text or file path | – | No (public CA) | AWS: `/opt/fa-api/ca/rds-ca-bundle.pem` (Amazon RDS CA bundle, installed by `setup-server.sh` after a checksum check). A **file path** readable by user `fa-api` (systemd environment files cannot hold multi-line PEM) |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | No | `true` \| `false` | `false` | No | **Refused in production** |
| `DB_POOL_MAX` | No | 1–50 | `10` | No | Pool + migration connections must stay below the RDS instance's `max_connections` |
| `SESSION_COOKIE_NAME` | No | `^[A-Za-z0-9_-]+$` | `__Host-fa_admin_sid` | No | **Must start with `__Host-`** |
| `CORS_PUBLIC_ORIGINS` | Yes in production | comma-separated exact origins (`scheme://host[:port]`) | empty | No | **Required; `https://` only** (the Netlify site origin today; add the new site origin before the website move, keep Netlify until it is retired). The EC2 template's `https://<site-domain>` placeholder must be replaced |
| `CORS_ADMIN_ORIGINS` | No | same format | empty | No | Empty in this phase (no admin UI); `https://` only if set |
| `FAST2SMS_API_KEY` | No | non-empty | – | **Secret** | Has no effect while SMS is disabled in code; leave unset |

### Cross-field rules enforced at startup (production)

1. `DB_SSL=true`.
2. `SESSION_COOKIE_NAME` starts with `__Host-`.
3. Every origin in `CORS_PUBLIC_ORIGINS` and `CORS_ADMIN_ORIGINS` is an exact `https://` origin.
4. `CORS_PUBLIC_ORIGINS` is not empty.
5. `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` is not `true`.
6. In every environment: `DB_MIGRATION_USER` and `DB_MIGRATION_PASSWORD` are set together or not at all.
7. `DB_HOST` contains no `<`, `>` or whitespace (an unfilled template placeholder). Error: `DB_HOST: Unfilled placeholder or whitespace`, name only. Other values, including today's TiDB host name, start as before.

## 13.3 Frontend variables

| Variable | When read | Format | Notes |
|---|---|---|---|
| `VITE_API_URL` | **Build time** (embedded in the bundle) | `http://` or `https://` URL; no credentials, query or fragment; trailing slashes removed | No fallback. Also used by `config/apiCsp.js` to add the API origin to `connect-src` in `dist/_headers`. Current production value: `https://advisor-group-mysql-api.onrender.com` |

| `VITE_SITE_ORIGIN` | **Build time** (`config/siteOrigin.js`) | exact `https://host` origin, no path or trailing slash | Optional. Set: the build rewrites the site address in `dist/robots.txt` and `dist/sitemap.xml`. Unset (Netlify today): output identical to `public/`. Invalid: the build fails. Set by the AWS deploy workflow from `SITE_URL` |

Set locally in `frontend/.env.local` (git-ignored) or in the Netlify build environment. Changing it requires a **new Netlify build**.

The AWS website deploy (`.github/workflows/frontend-deploy.yml`, manual) reads GitHub Actions **variables** (not secrets) of the `production` environment: `AWS_REGION`, `FRONTEND_DEPLOY_ROLE_ARN`, `FRONTEND_BUCKET`, `CLOUDFRONT_DISTRIBUTION_ID`, `SITE_URL` (`https://<site-domain>`, lower case, no trailing slash; also passed as `VITE_SITE_ORIGIN`) and `VITE_API_URL`. None exists yet.

## 13.4 Values by environment

| Variable | Local development | CI | Production today (Render) | Planned AWS |
|---|---|---|---|---|
| `NODE_ENV` | `development` | `test` | `production` (assumed; not verifiable) | `production` |
| `DB_SSL` | `false` | `false` | `true` (enforced by code) | `true` |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | `true` | `true` | `false` (enforced) | `false` |
| `SESSION_COOKIE_NAME` | `fa_admin_sid` | default | `__Host-…` (enforced) | `__Host-fa_admin_sid` |
| `CORS_PUBLIC_ORIGINS` | `http://localhost:5173` | unset | Netlify origin (not verifiable) | `https://advisor-group-company.netlify.app` and any custom domain |
| `TRUST_PROXY` | `0` | `0` | not verifiable | `1` (one nginx hop) |
| `HOST` | unset | unset | not verifiable | unset → `127.0.0.1` |
| `DB_HOST`/`DB_PORT` | `127.0.0.1`/`3306` | `127.0.0.1`/`3306` | TiDB Cloud (test data) | Amazon RDS endpoint / `3306` |
| `VITE_API_URL` | `http://localhost:5000` | Render URL | Render URL | AWS API URL (to be decided) |
| `VITE_SITE_ORIGIN` | unset | unset, and `https://www.example.com` for the AWS-style check build | unset (Netlify) | `SITE_URL` (domain to be decided) |

## 13.5 Handling secrets

- Never put secret values in Git, Confluence, tickets, chat or command lines.
- Locally, type passwords at hidden prompts (`Read-Host -AsSecureString`) and remove temporary `$env:` variables afterwards.
- Planned AWS layout (`DEPLOYMENT_AWS.md` §5, templates in `deploy/aws/env/`): secrets kept in AWS Secrets Manager and rendered by `deploy/aws/scripts/render-secrets.sh` into `/etc/fa-api/secrets.env` (root, `0600`); non-secret settings in `/etc/fa-api/config.env` (root, `0644`); migration credentials never stored on the server (typed or read from Secrets Manager into a temporary `0600` file that `run-migrations.sh` shreds). The application has no AWS SDK, so values must be in the process environment before Node starts. Nothing of this exists yet. Full reference: `backend-mysql/docs/ENVIRONMENT_VARIABLES.md`.
- The API reads the database password once at start: after a rotation the secret file must be re-rendered and the service restarted.
- Rotating any production credential requires owner approval.
