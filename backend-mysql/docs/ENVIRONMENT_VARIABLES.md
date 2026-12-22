# Environment variables reference

Source of truth: `backend-mysql/src/config/env.js` (validated with zod at start; errors list
variable **names** only, never values). Check a configuration without starting the API:

```bash
npm run check:config            # local: reads backend-mysql/.env outside production
npm run check:config -- --db    # also connects: SELECT 1 and the negotiated TLS version
sudo /opt/fa-api/bin/fa-api-run npm run check:config -- --db   # on the EC2 instance
```

`check:config` prints a summary in which secrets, user names and host names show only as
`set` / `not set`, and warns about risky production values (`TRUST_PROXY=0`,
`PROXY_DIAGNOSTICS=true`, a non-loopback `HOST`, a `DB_HOST` that is not a plain host name,
migration credentials in the service environment). Warnings never print a value and do not
stop the API; only the schema errors below do. With `--db` in production it fails if the
connection is not encrypted.

Where values live:

| Environment | Non-secret values | Secrets |
|---|---|---|
| Local development | `backend-mysql/.env` (git-ignored; template `.env.example`) | same file, local-only test values |
| Tests | `backend-mysql/.env.test` (git-ignored), disposable local database only | same file |
| CI | workflow `env:` (throwaway MySQL container) | none needed |
| Render (current production) | Render dashboard | Render dashboard |
| AWS EC2 (planned) | `/etc/fa-api/config.env` (root 0644), template `deploy/aws/env/config.env.example` | `/etc/fa-api/secrets.env` (root 0600) rendered from Secrets Manager `fa-api/prod/runtime` |

A `.env` file is **never** read when `NODE_ENV=production`.

## Backend (API)

| Variable | Required | Default | Production (AWS) value | Secret | Notes |
|---|---|---|---|---|---|
| `NODE_ENV` | yes in prod | `development` | `production` | no | Enables the production checks below. Migration commands refuse to run unless it is set explicitly. |
| `PORT` | no | `5000` | `5000` | no | nginx proxies to `127.0.0.1:5000`. |
| `HOST` | no | unset → `127.0.0.1` in production, all interfaces otherwise | **leave unset** | no | `check:config` warns on a non-loopback value in production. |
| `LOG_LEVEL` | no | `info` | `info` | no | `fatal` … `trace`, `silent`. |
| `TRUST_PROXY` | no | `0` | `1` (nginx only) | no | Number of trusted proxy hops; must match nginx's `X-Forwarded-For $remote_addr`. Drives rate limits, lockout and audit IPs. `2` only if an ALB is added in front of nginx. |
| `PROXY_DIAGNOSTICS` | no | `false` | `false` | no | Temporary measurement aid (P2-02). `check:config` warns if `true`. |
| `DB_HOST` | yes | – | Amazon RDS instance endpoint (`<instance>.<id>.<region>.rds.amazonaws.com`) | no (but do not publish) | Host name only (no `mysql://` URL, user, port or path). Must match the TLS certificate (host name is verified). Never an IP address, CNAME or alias in production. In production the API refuses to start if the value still contains `<` or `>` (an unfilled placeholder from `config.env.example`) or any whitespace: error `DB_HOST: Unfilled placeholder or whitespace` (name only, never the value). With `DB_SSL=true` (any environment) an IP address is refused: error `DB_HOST: With DB_SSL=true, DB_HOST must be the DNS name on the server certificate, not an IP address` (the driver cannot verify a certificate's name against an IP; finding B11). Without TLS (local and CI test databases) `127.0.0.1` keeps working. Any other value starts as before (TiDB and RDS host names); `check:config` warns, without printing it, when it is not a plain host name (letters, digits, `.`, `-`, `:`), for example a URL or a path. |
| `DB_PORT` | no | `3306` | `3306` | no | |
| `DB_USER` | yes | – | application account | **yes** | Table-level grants only (`deploy/aws/sql/app-grants.sql`). |
| `DB_PASSWORD` | yes | – | | **yes** | Letters and digits only (systemd file format). |
| `DB_MIGRATION_USER` | no | – | **not** in the service environment | **yes** | Both or neither. Used only by `migrate`, `migrate:status`, `migrate:rollback`; supplied by `run-migrations.sh` for one command. |
| `DB_MIGRATION_PASSWORD` | no | – | as above | **yes** | |
| `DB_NAME` | yes | – | `advisor_group_company` | no | `^[A-Za-z0-9_]+$`. |
| `DB_SSL` | yes in prod | `false` | `true` | no | Production refuses `false`. |
| `DB_SSL_CA` | no | Node's built-in CA list | `/opt/fa-api/ca/rds-ca-bundle.pem` (installed by `setup-server.sh` from `deploy/aws/rds/`, checksum verified) | no | PEM text or a file path; use a path in systemd files. The file must be readable by user `fa-api` (not under `/etc/fa-api`, which is `0750` root). |
| `DB_POOL_MAX` | no | `10` | `10` | no | 1–50. Keep below the cluster's connection limit minus migrations (5) and operators. |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | no | `false` | `false` | no | Local MySQL without TLS only; refused in production. |
| `SESSION_COOKIE_NAME` | no | `__Host-fa_admin_sid` | default | no | Production requires the `__Host-` prefix (HTTPS only). Local HTTP development may use `fa_admin_sid`. |
| `CORS_PUBLIC_ORIGINS` | yes in prod | empty | `https://advisor-group-company.netlify.app` today; after the website move the site's own origin(s) (decision E4) | no | Exact origins, comma-separated, `https://` only in production. Without it the API refuses to start in production. The EC2 template (`deploy/aws/env/config.env.example`) holds `https://<site-domain>`; replace it with the real origin before start (the `<` `>` placeholder is refused as not an exact origin). Keep the Netlify origin listed until the Netlify site is retired. |
| `CORS_ADMIN_ORIGINS` | no | empty | empty | no | No admin web UI exists. |
| `FAST2SMS_API_KEY` | no | – | unset while SMS is switched off in code | **yes** | With SMS disabled (`SECURITY.sms.sendingEnabled = false`) every SMS is recorded as `skipped/sms_disabled`. |

Fixed in code, not configurable (`src/config/security.js`, `src/server.js`): body limits
(16 kB public, 50 kB admin), rate limits (5 enquiries / 10 min per IP; 10 logins / 15 min per
IP), login lockout (5 per account + IP, 20 per account, 15 min), session lifetimes, HTTP
keep-alive 65 s, shutdown timeout 10 s.

## Deployment scripts (EC2, `deploy/aws/scripts`)

| Variable | Used by | Meaning |
|---|---|---|
| `FA_API_DIR` | `fa-api-run` | Release directory to run in (default `/opt/fa-api/current`). |
| `FA_API_EXTRA_ENV` | `fa-api-run` | Extra environment file (used by `run-migrations.sh` for the migration credentials). |
| `MIGRATION_SECRET_ID` | `run-migrations.sh` | Read migration credentials from this Secrets Manager secret instead of prompting (decision AWS-11). |
| `HEALTH_TRIES` | `healthcheck.sh` | Attempts, 2 s apart (default 15). |

## Frontend (build time: Netlify today, S3 + CloudFront later)

| Variable | Required | Value | Notes |
|---|---|---|---|
| `VITE_API_URL` | yes | today `https://advisor-group-mysql-api.onrender.com`; after the AWS cutover `https://<api-domain>` | Origin only, no trailing slash, `https://`. Baked in at build time; the build also writes it into the `connect-src` of `_headers` (`frontend/config/apiCsp.js`). Changing it requires a new Netlify deploy. No fallback: a missing or invalid value makes every form submission fail with a configuration error. |
| `VITE_SITE_ORIGIN` | no | Netlify: **unset**; AWS: set by `frontend-deploy.yml` from the `SITE_URL` variable | Exact `https://host` origin, no path, no trailing slash. When set, the build rewrites the site address in `dist/robots.txt` and `dist/sitemap.xml` (`frontend/config/siteOrigin.js`); `public/` stays the source of truth. Unset: the build output is byte-identical to `public/` (CI checks this). An invalid value **fails the build**, so a sitemap can never point at the wrong site. Canonical / Open Graph URLs come from `SITE_ORIGIN` in `src/config/seo.js` and are not changed by it. |

### GitHub Actions variables (`production` environment, AWS website deploy)

Read by `.github/workflows/frontend-deploy.yml` (manual run only). Repository or environment
**variables**, not secrets: none of them is a credential (access is through GitHub OIDC).

| Variable | Value | Notes |
|---|---|---|
| `AWS_REGION` | the region of the bucket and role | |
| `FRONTEND_DEPLOY_ROLE_ARN` | ARN of the deploy role (`deploy/aws/iam/`) | Trust limited to this repository and the `production` environment. |
| `FRONTEND_BUCKET` | private S3 bucket name | |
| `CLOUDFRONT_DISTRIBUTION_ID` | distribution ID | |
| `SITE_URL` | `https://<site-domain>` | Must match `^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?$` (lower case, no trailing slash) or the workflow stops before building. Passed to the build as `VITE_SITE_ORIGIN` and to `deploy-frontend.sh --site`. |
| `VITE_API_URL` | `https://<api-domain>` | As in the table above. |

The AMFI ARN for the mutual-fund disclaimer is a source constant, not an environment variable:
`AMFI_ARN` in `frontend/src/config/regulatory.js` (decision A2; only `ARN-<digits>` is shown).
