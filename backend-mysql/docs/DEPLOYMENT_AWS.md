# AWS deployment guide (backend-mysql)

How the First Advisor Group enquiry API runs on AWS: **one EC2 instance (Ubuntu 24.04, Node.js
22) behind nginx with HTTPS, using a new, empty Amazon RDS for MySQL 8.4 database in a private
subnet.** The database is initialised from the project's migrations (schema and reference data);
the TiDB Cloud database was used for testing only and **no TiDB data is migrated** (decision
AWS-15). The website moves from Netlify to S3 + CloudFront as a separate step after the API
cutover; its files, OIDC role and workflow are prepared in
[`deploy/aws/frontend/README.md`](../../deploy/aws/frontend/README.md). Until then it stays on
Netlify.

**This is a prepared plan with tested configuration, not a record of anything built.** No AWS
resource exists yet and nothing has been deployed. Open decisions are listed in
[section 12](#12-decision-register); they must be made by the business or the AWS account owner.

Every statement carries one of these labels:

| Label | Meaning |
|---|---|
| **Verified** | Exists in this repository today and is covered by tests or was run in a local rehearsal (file named). |
| **Proposed** | Recommended value or procedure; not approved. |
| **Decision needed (ID)** | Cannot be filled in until the named decision is made. |

Paths are relative to the repository root unless stated otherwise. Placeholders look like
`<api-domain>`; none has a decided value.

Related documents:

| Document | Purpose |
|---|---|
| [`deploy/aws/README.md`](../../deploy/aws/README.md) | The configuration files and scripts, and the order to use them |
| [`PRODUCTION_CHECKLIST.md`](PRODUCTION_CHECKLIST.md) | Go-live checklist (done / pending) |
| [`ROLLBACK_RUNBOOK.md`](ROLLBACK_RUNBOOK.md) | Rollback of code, configuration, database and frontend |
| [`ENVIRONMENT_VARIABLES.md`](ENVIRONMENT_VARIABLES.md) | Every variable, its production value and where it is stored |
| [`BACKUP_RESTORE.md`](BACKUP_RESTORE.md) | Amazon RDS backups, point-in-time restore and restore drill |
| [`database/TIDB-PRODUCTION.md`](database/TIDB-PRODUCTION.md) | Historical: TiDB test-database findings (not used for the AWS go-live) |

Contents:
[1. Architecture](#1-architecture) ·
[2. AWS resources](#2-aws-resources) ·
[3. Network, firewall and operator access](#3-network-firewall-and-operator-access) ·
[4. Amazon RDS database and accounts](#4-amazon-rds-database-and-accounts) ·
[5. Secrets and configuration](#5-secrets-and-configuration) ·
[6. nginx, HTTPS and proxy trust](#6-nginx-https-and-proxy-trust) ·
[7. systemd service](#7-systemd-service-why-systemd-and-not-pm2) ·
[8. First deployment](#8-first-deployment) ·
[9. Routine release and migrations](#9-routine-release-and-migrations) ·
[10. Verification after a deployment](#10-verification-after-a-deployment) ·
[11. Logs, monitoring and alerts](#11-logs-monitoring-and-alerts) ·
[12. Decision register](#12-decision-register)

---

## 1. Architecture

```text
 Visitors ──HTTPS──► Netlify (static frontend, VITE_API_URL=https://<api-domain>)
    │
    │ browser form POST https://<api-domain>/api/contact   (CORS: exact Netlify origin)
    ▼
 ┌────────────── AWS <region> ─────────────────────────────────────────┐
 │  EC2 (Ubuntu 24.04, Elastic IP, security group sg-fa-api)           │
 │   nginx :443 (Let's Encrypt)  ── :80 only ACME + redirect           │
 │     │ X-Forwarded-For = $remote_addr  (TRUST_PROXY=1)               │
 │     ▼                                                               │
 │   node src/server.js  127.0.0.1:5000  (systemd unit fa-api,         │
 │                                         user fa-api)                │
 │   CloudWatch agent ──► CloudWatch Logs / metrics ──► SNS alerts     │
 └─────────────┬───────────────────────────────────────────────────────┘
               │ MySQL protocol over TLS (port 3306), certificate + hostname verified
               │ against the Amazon RDS CA bundle (DB_SSL_CA)
               ▼
 ┌─ private subnets (2 AZs), security group sg-rds: 3306 from sg-fa-api only ─┐
 │  Amazon RDS for MySQL 8.4 (database advisor_group_company, not public)     │
 │  automated backups + point-in-time restore, encrypted, deletion protection │
 └────────────────────────────────────────────────────────────────────────────┘
```

### 1.1 What the code supports (Verified)

| Fact | Source |
|---|---|
| Node.js 22 only (`engines` `>=22 <23`, `.nvmrc` 22, CI on Node 22). | `backend-mysql/package.json` |
| In production it binds `127.0.0.1:${PORT}` (default 5000) unless `HOST` is set. | `src/config/env.js`, `src/server.js` |
| Refuses to start in production unless `DB_SSL=true`, the cookie name starts with `__Host-`, `CORS_PUBLIC_ORIGINS` has at least one exact `https://` origin, and `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` is off. Errors name variables, never values. | `src/config/env.js` |
| Never reads a `.env` file when `NODE_ENV=production`. | `src/config/env.js` |
| Database TLS: certificate chain **and hostname** verified, TLS 1.2 minimum; CA from `DB_SSL_CA` (path or PEM) or Node's built-in CA list. Strict SQL mode and UTC on every connection. | `src/config/database.js` |
| `SELECT 1` at start; exits 1 if the database is unreachable (systemd then restarts it). | `src/server.js` |
| `GET /health` → `200 {"status":"ok","db":"ok"}` or `503 {"status":"error","db":"unavailable"}`. | `src/app.js` |
| HTTP keep-alive 65 s, headers timeout 66 s. | `src/server.js` |
| Graceful shutdown on `SIGTERM`, capped at 10 s. | `src/server.js`, `src/lib/lifecycle.js` |
| Admin sessions live in the database (`admin_sessions`): a restart does not log anyone out. | `src/modules/auth/sessions.js` |
| Rate limits are **in memory, per process**. | `src/middlewares/rateLimiters.js` |
| Login lockout: 5 failures per account **per source IP** in 15 min lock that account for that IP only; 20 failures per account from all sources lock the account for 15 min. | `src/config/security.js`, `src/modules/auth/service.js` |
| `npm run check:config [-- --db]` validates the configuration without printing secrets and, with `--db`, checks the database connection and reports the negotiated TLS version. | `src/lib/configCheck.js` |

### 1.2 Consequences

* **Exactly one API process on one instance** (Verified requirement). A second process would
  have its own rate-limit counters. Scaling out needs a shared rate-limit store first (code
  change, out of scope).
* A deployment restarts the process: requests in the few seconds of restart get `502` from
  nginx. There is no zero-downtime deployment with a single instance.
* **Node.js 22 reaches end of life on 2027-04-30.** Moving to Node 24 needs a CI run on 24
  and a change to `engines` (decision AWS-14).

---

## 2. AWS resources

None of these exist. Create them in the AWS account chosen by the business (**AWS-0**).

| # | Resource | Proposed setting | Decision |
|---|---|---|---|
| 1 | Region | `<region>`; `ap-south-1` (Mumbai) is a candidate for Indian customer data | **AWS-1** |
| 2 | VPC / subnets | Dedicated VPC: 2 public subnets (EC2) and 2 **private** subnets (RDS) in 2 availability zones; no NAT gateway (RDS needs no outbound access) | **NET-1** |
| 3 | EC2 instance | Ubuntu Server 24.04 LTS, `t3.small` / `t4g.small` class (2 GB RAM) is enough for this API; architecture x86_64 or arm64 (the `argon2` native module ships prebuilt binaries for both) | **AWS-2** |
| 4 | EBS root volume | gp3, 20 GiB, **encrypted** | Proposed |
| 5 | Elastic IP | Fixed address for the API DNS record | Proposed |
| 6 | Security group `sg-fa-api` | Section 3 | Proposed |
| 7 | IAM role + instance profile `fa-api-ec2` | `AmazonSSMManagedInstanceCore`; `CloudWatchAgentServerPolicy`; inline `secretsmanager:GetSecretValue` on the runtime secret ARN only (+ `kms:Decrypt` if a customer-managed key is used) and `logs:PutRetentionPolicy` on `/fa-api/prod/*` (the agent config sets `retention_in_days`, which the managed policy does not allow); JSON in `deploy/aws/iam/ec2-instance-*.json`; **no** S3 permission (releases arrive through presigned URLs, row 17) | Proposed; **AWS-11** for the migration secret |
| 8 | Secrets Manager | `fa-api/prod/runtime` (`DB_USER`, `DB_PASSWORD`, optional `FAST2SMS_API_KEY`); `fa-api/prod/migration` (`DB_MIGRATION_USER`, `DB_MIGRATION_PASSWORD`) | Proposed; **AWS-11** |
| 9 | CloudWatch log groups | `/fa-api/prod/app` (90 d), `/fa-api/prod/nginx-access` (30 d), `/fa-api/prod/nginx-error` (90 d) | **AWS-10** |
| 10 | SNS topic | `fa-api-prod-alerts`, e-mail subscribers | **AWS-10** |
| 11 | CloudWatch alarms + metric filters | [`deploy/aws/cloudwatch/alarms.md`](../../deploy/aws/cloudwatch/alarms.md) | AWS-10 |
| 12 | Route 53 health check | `https://<api-domain>/health`, search string `"db":"ok"` | AWS-10 (cost) |
| 13 | DNS record | `A` record `<api-domain>` → Elastic IP (wherever the domain's DNS is hosted) | **AWS-3** |
| 14 | EC2 auto-recovery | CloudWatch alarm on `StatusCheckFailed_System` with the recover action | Proposed |
| 15 | EBS snapshots (optional) | Data Lifecycle Manager daily snapshot of the root volume, 7 days. The instance holds no customer data (only config and releases), so this only speeds up rebuilding | Proposed |
| 16 | AWS Budgets alert | Monthly cost alert | Proposed |
| 17 | S3 bucket `fa-api-prod-releases-<account-id>` | Private release transfer: Block Public Access on, ACLs disabled, SSE-S3, TLS-only policy, objects expire after 7 days; the operator uploads, the instance downloads with a 15-minute presigned URL ([`RELEASE_TRANSFER.md`](RELEASE_TRANSFER.md)) | Proposed |
| 18 | DB subnet group `fa-db-private` | The 2 private subnets only | NET-1 |
| 19 | Security group `sg-rds` | Inbound TCP 3306 from `sg-fa-api` only (section 3.1) | Proposed |
| 20 | DB parameter group `fa-mysql84` | Family `mysql8.4`: `require_secure_transport=1`; `character_set_server=utf8mb4`, `collation_server=utf8mb4_0900_ai_ci`; `time_zone=UTC`; `slow_query_log=1`, `long_query_time=1` (the app sets `sql_mode` per connection) | Proposed |
| 21 | RDS instance | MySQL **8.4** (CI tests 8.0 and 8.4); `<db-instance-class>`; gp3 storage with an autoscaling limit; **not publicly accessible**; storage encryption on; deletion protection on; automated backups `<days>` with point-in-time restore; certificate authority `rds-ca-rsa2048-g1`; master password managed in Secrets Manager by RDS; auto minor version upgrade in a set maintenance window; export the error and slow-query logs to CloudWatch | **DB-2** (class, Multi-AZ, retention) |
| 22 | Secrets Manager | `fa-api/prod/migration` with the migration account; the RDS-managed master secret (never read by the instance) | **AWS-11** |
| – | GitHub (existing) | Environment `production` with required reviewers (only needed for the later automated deploy, section 9.4); branch protection on `main` | **AWS-6** |

**Not needed for the API:** load balancer, NAT gateway, ACM certificate (Let's Encrypt on the
instance is used instead), RDS Proxy. The website's S3 bucket, CloudFront distribution, ACM
certificate (us-east-1), GitHub OIDC provider and deploy role are listed in
[`deploy/aws/frontend/README.md`](../../deploy/aws/frontend/README.md) (templates in
`deploy/aws/frontend/` and `deploy/aws/iam/`). The JSON for row 7's instance role is
`deploy/aws/iam/ec2-instance-*.json`.

---

## 3. Network, firewall and operator access

### 3.1 Security group `sg-fa-api` (Proposed)

| Direction | Port | Source / destination | Why |
|---|---|---|---|
| Inbound | TCP 443 | `0.0.0.0/0`, `::/0` | API over HTTPS |
| Inbound | TCP 80 | `0.0.0.0/0`, `::/0` | Let's Encrypt HTTP-01 challenge and redirect to HTTPS (nothing else is served) |
| Inbound | TCP 22 | **closed** (recommended: Session Manager). If decision AWS-5 allows SSH: named admin IPs only | operator access |
| Inbound | TCP 5000 | **never** | the API binds 127.0.0.1 too: two independent barriers |
| Outbound | TCP 443 | `0.0.0.0/0` | apt, npm registry, GitHub, AWS APIs (SSM, Secrets Manager, CloudWatch), Let's Encrypt, Fast2SMS |
| Outbound | TCP 3306 | security group `sg-rds` | database |
| Outbound | UDP 123 | Amazon Time Sync (`169.254.169.123`, link-local, always allowed) | clock |

Outbound can be left at the default "all" if the team prefers; the list above is the minimum.

Security group **`sg-rds`** (Proposed): inbound **TCP 3306 from `sg-fa-api` only** (a
security-group reference, not an address range); nothing else inbound; no outbound rule is
needed. The RDS instance has no public address, so nothing outside the VPC can reach it.
Operators who need a SQL session use Session Manager port forwarding through the API instance
(`AWS-StartPortForwardingSessionToRemoteHost` to the RDS endpoint, port 3306): no bastion, no
public endpoint, no SSH.

### 3.2 Host firewall

`ufw` is optional because the security group already filters. If enabled: `ufw default deny
incoming; ufw allow 80/tcp; ufw allow 443/tcp; ufw enable` (add 22/tcp only if SSH is used,
**before** enabling).

### 3.3 Operator access and SSH hardening (Proposed, decision AWS-5)

* **Recommended: no SSH.** Use AWS Systems Manager Session Manager (the instance role has
  `AmazonSSMManagedInstanceCore`; the SSM agent is preinstalled on Ubuntu AMIs). Sessions can
  be logged to CloudWatch. Port 22 stays closed.
* If SSH is nevertheless required: install
  [`deploy/aws/ssh/99-fa-hardening.conf`](../../deploy/aws/ssh/99-fa-hardening.conf) (keys only,
  no root, no forwarding), validate with `sshd -t`, and open port 22 only to named IPs.
* IMDSv2 required (instance metadata option "HttpTokens = required").
* Automatic security updates: `setup-server.sh` enables `unattended-upgrades`. Kernel updates
  need a reboot in a maintenance window (the API restarts automatically with the machine).

---

## 4. Amazon RDS database and accounts

### 4.1 Connection and TLS (Verified in a local rehearsal, 2026-12-17)

`DB_HOST` is the **RDS instance endpoint exactly as the console shows it**
(`<instance>.<id>.<region>.rds.amazonaws.com`), `DB_PORT=3306`, `DB_SSL=true`. The app verifies
the certificate chain and that the certificate names `DB_HOST`, so a CNAME, Route 53 alias or
IP address fails (with an IP, Node checks the certificate against `localhost`).

**CA certificate.** RDS certificates chain to Amazon RDS root CAs that are not in Node's
built-in list. The repository holds a reviewed copy of AWS's global bundle,
[`deploy/aws/rds/global-bundle.pem`](../../deploy/aws/rds/global-bundle.pem), and its SHA-256.
`setup-server.sh` verifies the checksum and installs it as
`/opt/fa-api/ca/rds-ca-bundle.pem` (root, `0644`); `config.env` sets
`DB_SSL_CA=/opt/fa-api/ca/rds-ca-bundle.pem`. (Not under `/etc/fa-api`: that directory is
`0750` root, and the app opens the file as user `fa-api`.) AWS publishes no checksum for the
bundle, so `deploy/aws/scripts/update-rds-ca-bundle.sh --check` (run by `deploy-config-ci`)
and the unit tests accept only valid, self-signed Amazon RDS root CAs; `--fetch` refreshes the
copy for review in a pull request.

**Test from the instance before the first deployment** (after `secrets.env` exists):

```bash
openssl s_client -connect <rds-endpoint>:3306 -starttls mysql -verify_return_error \
  -CAfile /opt/fa-api/ca/rds-ca-bundle.pem -verify_hostname <rds-endpoint> </dev/null | grep 'Verify return code'
sudo /opt/fa-api/bin/fa-api-run npm run check:config -- --db   # inside a release directory
```

Expected: `Verify return code: 0 (ok)`, then `Database reachable (SELECT 1 OK), TLS TLSv1.3 …`
(or TLSv1.2). A wrong CA or name gives `FAIL database connection: HANDSHAKE_SSL_ERROR`
(Verified: rehearsal with a certificate for another name, with the RDS bundle against a
non-RDS server, and with an IP address).

### 4.2 Accounts and least privilege (Verified in a local rehearsal on MySQL 8.4.13)

| Account | Privileges on `advisor_group_company` | Used by | Stored in |
|---|---|---|---|
| RDS master (`admin`) | RDS master set | creating the database and the two accounts below; emergencies. **Never** used by the app | RDS-managed secret (`manage_master_user_password`) |
| application account | table-level grants in [`deploy/aws/sql/app-grants.sql`](../../deploy/aws/sql/app-grants.sql) (no DDL; no DELETE except on business-access rows) | the API, `admin:create`, `check:config` | `fa-api/prod/runtime` → `/etc/fa-api/secrets.env` |
| migration account | `SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES` | `run-migrations.sh` only | `fa-api/prod/migration`, never on disk except a temporary file during a migration |

Order on the fresh database (run as the RDS master over TLS, through Session Manager port
forwarding or from the instance):

1. [`deploy/aws/sql/db-users.sql`](../../deploy/aws/sql/db-users.sql): creates the database
   (`utf8mb4`, `utf8mb4_0900_ai_ci`) and both accounts with `REQUIRE SSL`, and grants the
   migration account its privileges.
2. The migrations (`run-migrations.sh apply`, [`GO_LIVE_PRODUCTION.md`](GO_LIVE_PRODUCTION.md)
   phase E).
3. [`deploy/aws/sql/app-grants.sql`](../../deploy/aws/sql/app-grants.sql): the application
   account's table grants. It must run **after** the migrations: before them MySQL refuses
   with `ERROR 1146 … doesn't exist` (Verified).

* Generate passwords of letters and digits only (for example `openssl rand -hex 24`):
  `render-secrets.sh` and `run-migrations.sh` refuse quotes, spaces, `$`, `#` and
  backslashes, which systemd environment files cannot hold safely.
* `'%'` relies on `sg-rds` (3306 from the API instance only) to restrict where connections come
  from.
* Both accounts use MySQL 8.4's default `caching_sha2_password` over TLS (mysql2 supports it);
  do not enable `mysql_native_password`.
* Table-level grants must be extended when a future migration adds a table the API uses:
  review `app-grants.sql` in every release that adds migrations (`deploy-release.sh` stops with
  exit 3 for those anyway).
* Pool: `DB_POOL_MAX=10` + up to 5 migration connections + operator sessions must stay below
  the instance's `max_connections` (depends on the instance class).
* Rehearsed end to end on 2026-12-17 against MySQL 8.4.13 with TLS required and a test CA:
  accounts, refusal of `app-grants.sql` before the migrations, `run-migrations.sh` status,
  refusals and fresh initialisation, `app-grants.sql`, `check:config --db` (TLSv1.3), DDL refused
  for the application account, `admin:create`, `/health` and an admin login.

### 4.3 Timeouts and retries (Verified, reviewed)

* Connect timeout is mysql2's default (10 s); keep-alive on pooled connections is enabled.
* **Queries are not retried** by design: enquiry inserts are not idempotent, and a retry could
  create duplicates. A failed request returns `500`/`503`; the client can resubmit.
* At start-up an unreachable database makes the process exit 1; systemd restarts it after
  5 s (up to 5 times in 5 minutes; then `systemctl reset-failed fa-api` after fixing the cause).
* An RDS Multi-AZ failover or a maintenance reboot drops open connections for about a minute:
  requests in that window fail (`500`/`503`) and later requests open new pool connections
  (expected behaviour of the mysql2 pool; not rehearsed).

---

## 5. Secrets and configuration

The app reads configuration only from environment variables. On EC2 they come from two files
that systemd loads (`EnvironmentFile=`) as root before dropping to user `fa-api`:

| File | Owner, mode | Contents | Template |
|---|---|---|---|
| `/etc/fa-api/config.env` | root, `0644` | non-secret settings | [`deploy/aws/env/config.env.example`](../../deploy/aws/env/config.env.example) |
| `/etc/fa-api/secrets.env` | root, `0600` | `DB_USER`, `DB_PASSWORD`, optional `FAST2SMS_API_KEY` | [`deploy/aws/env/secrets.env.example`](../../deploy/aws/env/secrets.env.example) |
| `/opt/fa-api/ca/rds-ca-bundle.pem` | root, `0644` | Amazon RDS CA bundle (4.1), installed by `setup-server.sh` | [`deploy/aws/rds/`](../../deploy/aws/rds/) |
| migration credentials | never stored on the instance | typed at a prompt or read from Secrets Manager into a `0600` file under `/run` that is shredded on exit | `run-migrations.sh` |

`secrets.env` is written by
[`render-secrets.sh fa-api/prod/runtime`](../../deploy/aws/scripts/render-secrets.sh)
(needs the AWS CLI v2: `sudo snap install aws-cli --classic`), or by hand with
`sudo install -m 0600 /dev/null /etc/fa-api/secrets.env && sudoedit /etc/fa-api/secrets.env`.
Values are never printed. Never put secrets in the unit file, user data, AMIs, shell history,
Git, tickets or chat.

**Rotation (decision AWS-11):** the API reads its password once at start. Rotate manually:
set the new password with `ALTER USER` as the RDS master, update the secret, re-render, `systemctl restart
fa-api`, check `/health`. Do not enable automatic Secrets Manager rotation without adding a
re-render-and-restart step.

Every variable is described in [`ENVIRONMENT_VARIABLES.md`](ENVIRONMENT_VARIABLES.md).

---

## 6. nginx, HTTPS and proxy trust

Files: [`deploy/aws/nginx/fa-api.conf`](../../deploy/aws/nginx/fa-api.conf) and
[`00-default-deny.conf`](../../deploy/aws/nginx/00-default-deny.conf).

| Setting | Value | Why (Verified in an Ubuntu 24.04 container with nginx 1.24) |
|---|---|---|
| Port 80 | ACME challenge, everything else `301` → HTTPS | certificate issuance and renewal |
| TLS | TLS 1.2 and 1.3 only, session tickets off | TLS 1.1 handshake refused |
| Certificate | Let's Encrypt via certbot (webroot), renewal timer + `reload-nginx` deploy hook, `certbot renew --dry-run` in setup | no ACM/ALB needed |
| Unknown host names | port 80 closes the connection (444); port 443 rejects the TLS handshake | no answers to scanners on the bare IP |
| `X-Forwarded-For` | `$remote_addr` (**replaces** anything the client sent) | a forged header reached the app as the real peer address |
| `TRUST_PROXY` | `1` | exactly one trusted hop: nginx |
| Body size | `client_max_body_size 64k` | above the app's 16 kB / 50 kB limits, so the app answers `413` itself; a 70 kB body got `413` from nginx |
| Timeouts | client body/header 15 s; proxy connect 5 s, read/send 60 s | slow-client protection; CSV export streams within 60 s |
| Security headers | **not** added by nginx | helmet in the app sends HSTS, CSP, `X-Frame-Options`, nosniff; doubling them breaks nothing but confuses audits |

**Why `TRUST_PROXY` and `X-Forwarded-For` must match.** Express skips `TRUST_PROXY` hops from
the right of `X-Forwarded-For`. Too low: every visitor shares nginx's address and one rate-limit
bucket. Too high, or nginx appending the client's header: a client can choose its own IP and
evade limits and the login lockout. `check:config` warns if `TRUST_PROXY=0` in production.

**Verification after go-live:** send 6 enquiries from one network: the 6th gets `429`, a request
from another network still gets `201`. The startup log line `server started` shows `trustProxy`.

`PROXY_DIAGNOSTICS` (temporary measurement aid from finding P2-02) must stay `false`;
`check:config` warns if it is on. It can be removed from the code once the AWS proxy chain has
been verified as above (decision **A6**).

---

## 7. systemd service (why systemd and not PM2)

File: [`deploy/aws/systemd/fa-api.service`](../../deploy/aws/systemd/fa-api.service).

**Decision: systemd** (Proposed; you asked for the safer option):

| | systemd | PM2 |
|---|---|---|
| Already on Ubuntu, no extra npm package with its own dependencies and updates | ✔ | ✘ |
| Starts at boot without an extra `pm2 startup` step | ✔ | needs setup |
| Secrets loaded by root from a `0600` file; the app user cannot read the file | ✔ | env must be readable by the PM2 user or put in an ecosystem file |
| Sandboxing (`ProtectSystem=strict`, no capabilities, `NoNewPrivileges`, syscall filter) | ✔ (exposure score 3.6 "OK" in `systemd-analyze security`) | ✘ |
| Restart limits, logs to journald, `SIGTERM` straight to Node | ✔ | ✔ (via its daemon) |
| Cluster mode | not wanted: the rate limits are per process | would break rate limits |

Key settings (Verified with `systemd-analyze verify` and a full rehearsal):
`User=fa-api`, `WorkingDirectory=/opt/fa-api/current`, both `EnvironmentFile=` lines,
`ExecStart=/usr/bin/node src/server.js` (not `npm start`, so `SIGTERM` reaches Node),
`TimeoutStopSec=20` (> the app's 10 s shutdown cap), `Restart=on-failure`, `RestartSec=5`,
`StartLimitBurst=5` per 300 s. `MemoryDenyWriteExecute` is deliberately absent (V8's JIT).

Release layout:

| Path | Owner, mode | Purpose |
|---|---|---|
| `/opt/fa-api/releases/<git-sha>/` | root:fa-api, `u=rwX,g=rX,o=` | one directory per release (backend-mysql + production `node_modules`) |
| `/opt/fa-api/current` | symlink | active release |
| `/opt/fa-api/previous-release` | file | path of the release active before the last switch |
| `/opt/fa-api/bin/` | root, 0755 | `fa-api-run`, `healthcheck.sh` |
| `/etc/fa-api/` | root, 0750 | configuration (section 5) |
| `/var/log/fa-api/app.log` | syslog:adm | copy of the journal for the CloudWatch agent |
| users | `fa-api` (runs the API, no shell, owns nothing), `fa-deploy` (runs `npm ci` during a deployment) | |

The app writes no files (logs go to stdout).

---

## 8. First deployment

Everything below is **Proposed**. The deployment goes **directly to production** (no staging
instance, decision AWS-12); the exact go-live order, approval gates, zero-traffic validation and
rollback triggers are in [`GO_LIVE_PRODUCTION.md`](GO_LIVE_PRODUCTION.md), which takes precedence
over this summary.
The deploy and rollback steps were rehearsed in a disposable Ubuntu 24.04 systemd container
(Verified, 2026-12-12: deploy, migration gate, automatic rollback of a broken release, manual
rollback, checksum refusal, graceful stop). The fresh-database steps (accounts, migrations,
grants, verified TLS, first admin) were rehearsed against MySQL 8.4.13 (Verified, 2026-12-17,
section 4.2).

1. **Decisions:** those marked "before go-live" in section 12.
2. **AWS:** create the resources in section 2 (VPC and subnets, security groups, RDS instance,
   instance with the role, Elastic IP). Point `<api-domain>` at the Elastic IP and wait for DNS.
3. **Database accounts:** as the RDS master over TLS, run `deploy/aws/sql/db-users.sql`
   (section 4.2); store both passwords in Secrets Manager.
4. **Bootstrap the server** (Session Manager shell):

   ```bash
   sudo apt-get update && sudo apt-get install -y git
   git clone --depth 1 --branch <release-tag-or-branch> https://github.com/dnyanesh121/advisor-group-company.git ~/fa
   sudo ~/fa/deploy/aws/scripts/setup-server.sh <api-domain> <ops-contact-email>
   ```

   It installs Node 22 (signed NodeSource repository), nginx, certbot, rsyslog, logrotate and
   unattended upgrades; creates users and directories; installs the unit (enabled, not
   started); obtains the certificate and tests renewal. It never writes secrets.
5. **Configure:** edit `/etc/fa-api/config.env` (`DB_HOST` = the RDS endpoint,
   `CORS_PUBLIC_ORIGINS`; `DB_PORT=3306` and `DB_SSL_CA` are already set); create
   `/etc/fa-api/secrets.env` with
   `sudo ~/fa/deploy/aws/scripts/render-secrets.sh fa-api/prod/runtime`; run the TLS test of
   section 4.1.
6. **Get a release:** run the **backend-release** workflow (GitHub → Actions →
   backend-release → Run workflow, input: the full 40-character commit SHA). It refuses unless
   `backend-mysql-ci` and `secret-scan` passed for that commit. Move the artifact
   `fa-api-<sha>` (tarball + `.sha256`) to the instance through the private S3 bucket with a
   15-minute presigned URL, verifying the checksum on both sides:
   [`RELEASE_TRANSFER.md`](RELEASE_TRANSFER.md) steps 1–6.
7. **Deploy:** `sudo ~/fa/deploy/aws/scripts/deploy-release.sh <sha> fa-api-<sha>.tar.gz`
   * The first run installs the release and stops with **exit 3** because the release has
     migrations the (non-existent) running release does not have. That is expected.
8. **Initialise the fresh database:** check with
   `sudo ~/fa/deploy/aws/scripts/run-migrations.sh status /opt/fa-api/releases/<sha>`.
   Expected on the new database: `No Completed Migration files Found.` and 4 pending. Take a
   manual RDS snapshot, then `run-migrations.sh apply` (asks for `initialise`, the snapshot
   confirmation and the database name). There is **no separate seed command**: migration
   `20261205000002_reference_data` inserts the reference data (6 businesses, 4 enquiry
   statuses, 3 roles, 8 permissions, 12 role-permission links). Expected afterwards: 4 applied,
   none pending. Then, as the RDS master, apply `deploy/aws/sql/app-grants.sql`.
9. **Switch:** re-run step 7 with `--migrations-applied`. It runs `check:config --db` with the
   real configuration, switches, restarts and checks `/health`.
10. **First super_admin** (required on the fresh database; the command refuses once one exists):
    `sudo /opt/fa-api/bin/fa-api-run npm run admin:create`. The named super-admin types their
    own e-mail, name and password (12–128 characters) at hidden prompts in the Session Manager
    session; the password never reaches arguments, history, logs or Git. Further admins are
    created through the admin API by that super-admin.
11. **Verify** (section 10), then CloudWatch agent with
    `sudo ~/fa/deploy/aws/scripts/setup-cloudwatch-agent.sh` (section 11).
12. **Frontend cutover** (separate, approved step): set Netlify's `VITE_API_URL` to
    `https://<api-domain>` (no trailing slash) and redeploy. The build regenerates the
    `connect-src` of `_headers` from it (`frontend/config/apiCsp.js`). Check the built bundle
    and the deployed `_headers` for the new URL. Keep the Render service running until the
    AWS API has served real traffic for the agreed period (decision **AWS-17**), so the
    frontend can be pointed back (see `ROLLBACK_RUNBOOK.md`).

---

## 9. Routine release and migrations

### 9.1 Release

1. Merge to the release branch; wait for `backend-mysql-ci` and `secret-scan` to pass.
2. Run **backend-release** with the commit SHA; move the artifact to the instance
   ([`RELEASE_TRANSFER.md`](RELEASE_TRANSFER.md)); clean up afterwards (its step 7).
3. `sudo deploy/aws/scripts/deploy-release.sh <sha> fa-api-<sha>.tar.gz`
   * Exit 0: deployed and healthy.
   * Exit 3: the release adds migrations. Read them, confirm they are **backwards
     compatible** with the running code (additive only), take/confirm a backup, apply with
     `run-migrations.sh apply /opt/fa-api/releases/<sha>`, then re-run with
     `--migrations-applied`.
   * Exit 1: either the pre-flight check failed (nothing switched) or the new release was
     unhealthy and the script **switched back automatically** to the previous release.
     Inspect `journalctl -u fa-api -n 100`.
4. Verify (section 10).

The script keeps the three newest releases plus the active and previous ones.

### 9.2 Migration rules (Verified safety in the code)

* Every migration command refuses unless `NODE_ENV` is explicitly set; production is a
  protected target.
* `migrate:rollback` rolls back one batch only, needs `--confirm-production-rollback=<DB_NAME>`
  on production, and refuses any batch containing the initial schema.
* **Production policy: never roll back a migration.** Fix forward, or restore (BACKUP_RESTORE.md).
* MySQL DDL is not transactional: a failed migration needs inspection, not a retry loop. On
  the fresh database the simplest recovery from a failed first `apply` is to restore the empty
  snapshot taken just before it (or recreate the database) and run it again. MySQL 8.4 enforces
  the schema's `CHECK` constraints; the API validates the same rules first.

### 9.3 Configuration change

Edit `/etc/fa-api/config.env` (or re-render `secrets.env`), run
`sudo /opt/fa-api/bin/fa-api-run npm run check:config -- --db`, then
`sudo systemctl restart fa-api` and `sudo /opt/fa-api/bin/healthcheck.sh`.

### 9.4 CI/CD (Verified workflows; deployment stays manual)

| Workflow | What it does |
|---|---|
| `backend-mysql-ci.yml` | `npm audit --omit=dev --audit-level=high`, then all Jest projects (unit, API, integration on MySQL 8.0) with the 80 % coverage gate (current coverage 100 %); runs on changes to `backend-mysql/**` and `deploy/**` |
| `frontend-ci.yml` | lint, tests (including the CloudFront headers policy, routing function and IAM templates), the Netlify build, an S3/CloudFront build with an example API origin, and `deploy-frontend.sh` against a stubbed AWS CLI |
| `frontend-deploy.yml` (new) | manual, `production` environment approval, GitHub OIDC → role `fa-website-deploy`: builds a `main` commit whose frontend-ci and secret scan passed, uploads it to S3 and invalidates CloudFront ([`deploy/aws/frontend/README.md`](../../deploy/aws/frontend/README.md)). Inert until its environment variables exist. |
| `secret-scan.yml` | gitleaks on every push and pull request |
| `deploy-config-ci.yml` (new) | shellcheck on the scripts, `nginx -t` on the site files in Ubuntu 24.04, `systemd-analyze verify` on the unit |
| `backend-release.yml` (new) | manual: builds the release tarball of a commit whose CI and secret scan passed, with a SHA-256 checksum; uploads it as an artifact for 30 days. **Does not deploy.** |

The website deployment uses GitHub OIDC (`frontend-deploy.yml`). For the API, an automated
deployment (GitHub OIDC → IAM role → SSM Run Command executing `deploy-release.sh`, gated by the
same `production` environment) is a possible later step (decision **AWS-6**). It is not
implemented: the API deployment stays manual.

---

## 10. Verification after a deployment

Most external checks are automated, read-only, by
`deploy/aws/scripts/verify-production.sh --api https://<api-domain> --ip <elastic-ip>` (also
installed as `/opt/fa-api/bin/verify-production.sh`; add `--frontend <website>` after the Netlify
cutover). It sends only GET and CORS-preflight requests.

| Check | Expected |
|---|---|
| `systemctl status fa-api` | `active (running)` |
| `journalctl -u fa-api -n 50` | `server started` with `host` `127.0.0.1`, `port` 5000, `trustProxy` 1; no `fatal` |
| `curl -s https://<api-domain>/health` | `{"status":"ok","db":"ok"}` |
| `curl -sI http://<api-domain>/` | `301` to `https://` |
| `curl -sI https://<api-domain>/health` | `strict-transport-security`, `content-security-policy: default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'`, `x-frame-options: DENY`, no `x-powered-by` |
| `curl -s https://<api-domain>/` | `Backend Running` |
| `curl -s -o /dev/null -w '%{http_code}' https://<api-domain>/api/contact` | `401` (GET is admin-only) |
| `curl -sk https://<elastic-ip>/` | TLS handshake refused (default-deny) |
| port 5000 from outside | refused / timed out |
| `sudo /opt/fa-api/bin/fa-api-run npm run check:config -- --db` | no `WARN`; `TLS TLSv1.3` (or 1.2) |
| admin login over HTTPS | `Set-Cookie: __Host-fa_admin_sid=…; Secure; HttpOnly; SameSite=Strict` |
| one test enquiry from the Netlify site | `201`; visible in the admin list (mark it as a test) |
| rate limit (once, after go-live) | 6th enquiry from one network `429`; another network `201` |

---

## 11. Logs, monitoring and alerts

* The app logs pino JSON to stdout → journald → rsyslog rule
  ([`30-fa-api-rsyslog.conf`](../../deploy/aws/logrotate/30-fa-api-rsyslog.conf)) writes only the
  `fa-api` lines, unchanged, to `/var/log/fa-api/app.log` (daily rotation, 14 kept). Verified
  with `rsyslogd -N1`, `logrotate -d` and a live `logger -t fa-api` test.
* The nginx access log uses the `fa_api_noquery` format (`deploy/aws/nginx/fa-api.conf`): the
  request path without its query string and without the referer, because admin searches and
  export filters (`?q=…`) can contain a customer's mobile number or e-mail. The field layout
  matches nginx's `combined` format, so the 5xx alarm's metric filter still works (verified on
  nginx 1.24). nginx's **error** log can still contain a full request line when an upstream
  error occurs; the agent config keeps it 90 days: shorten that if needed (decision AWS-10).
* Sensitive fields are redacted by the app (authorization, cookies, CSRF token, request bodies,
  passwords, API keys, mobile, email, name, message); errors are logged as class, code and
  stack only.
* **CloudWatch agent:** `sudo ~/fa/deploy/aws/scripts/setup-cloudwatch-agent.sh`, after the API
  has started (its first log line creates `app.log`). It installs the AWS package only if its
  signature matches AWS's published key (fingerprint `9376 16F3 450B 7D80 6CBD 9725 D581 6730
  3B78 9C72`), adds the agent user `cwagent` to group `adm`, loads
  [`amazon-cloudwatch-agent.json`](../../deploy/aws/cloudwatch/amazon-cloudwatch-agent.json),
  restarts the agent and checks access. Expected last line: `RESULT: the CloudWatch agent can
  read every log file it ships`. The agent ships `app.log` and the nginx logs, plus memory and
  disk metrics (namespace `FaApi`).
  * **Why `adm`:** the agent runs as `cwagent`, which the AWS package creates in its own group
    only. `/var/log/fa-api` (`syslog:adm 0750`) and the nginx logs (`www-data:adm 0640` from
    their first rotation on) are readable by group `adm` only. Without it the agent ships
    nothing and every log-based alarm stays silent (reproduced on Ubuntu 24.04 with agent
    1.300075.0). `adm` is Ubuntu's read-only log group; the agent sends only the files listed
    in its configuration. A running process keeps its old groups, so the agent must be
    restarted after the change (the script does).
  * **Check at any time** (changes nothing): `sudo ~/fa/deploy/aws/scripts/setup-cloudwatch-agent.sh --check`.
    Reproducible test: `deploy/aws/tests/cloudwatch-agent-access.sh` (Docker, Ubuntu 24.04 with
    systemd, the real agent package, no AWS account), also run by `deploy-config-ci`.
* **Alarms:** [`deploy/aws/cloudwatch/alarms.md`](../../deploy/aws/cloudwatch/alarms.md)
  (fatal errors, unhandled errors, database unavailable, sweeper failures, rate-limit spikes,
  nginx 5xx, status checks, CPU/memory/disk, external `/health` check). Send a test
  notification and confirm it arrives.
* Database: RDS publishes its metrics to CloudWatch (alarms in `alarms.md`); export the RDS
  error and slow-query logs to CloudWatch Logs; subscribe the same recipients to RDS event
  notifications (failover, maintenance, low storage, backup failures).

---

## 12. Decision register

Nothing here is decided unless marked **Closed**. "Before go-live" items block the first
production deployment.

| ID | Decision | Needed |
|---|---|---|
| **AWS-0** | Which AWS account; who owns it, billing, root-account MFA | before provisioning |
| **AWS-1** | Region (data residency; `ap-south-1` is a candidate) | before provisioning |
| **AWS-2** | Instance type and CPU architecture | before provisioning |
| **AWS-3** | API domain name `<api-domain>` and where its DNS is managed | before provisioning |
| **AWS-4** | TLS termination. **Proposed: nginx + Let's Encrypt on the instance (`TRUST_PROXY=1`)**; an ALB would change `TRUST_PROXY` to 2 and the nginx `X-Forwarded-For` line | before provisioning |
| **AWS-5** | Operator access: Session Manager only (recommended) or SSH; who has access | before provisioning |
| **AWS-6** | Who may deploy; manual deployment (prepared) or later OIDC + SSM automation | before go-live |
| **AWS-7** | Backup RPO/RTO, extra exports, restore-drill interval (BACKUP_RESTORE.md) | before go-live |
| **AWS-9** | Incident severity, on-call contacts, customer communication | before go-live |
| **AWS-10** | Log retention, alarm recipients, external health check | before go-live |
| **AWS-11** | Secret rotation; whether the instance role may read the migration secret | before go-live |
| **AWS-12** | Staging instance. **Closed 2026-12-12: none; the owner chose a direct production deployment.** Replaced by the local systemd rehearsal, zero-traffic validation on the production instance and Netlify rollback (`GO_LIVE_PRODUCTION.md` section 0) | closed |
| **AWS-13** | Emergency procedure to end all admin sessions. The tool exists (`npm run sessions:revoke-all`, see `backend-mysql/README.md`); still to decide: who may run it, when, and who is informed | before go-live |
| **AWS-14** | Node 24 upgrade before Node 22 end of life (2027-04-30) | by 2027-03 |
| **AWS-15** | Database platform. **Decided 2026-12-17 by the project owner: a new Amazon RDS for MySQL 8.4 database, initialised from the migrations; the TiDB Cloud test data is not migrated.** (Replaces the earlier "stay on TiDB Cloud".) Record the written approval with the go-live evidence | decided |
| **AWS-16** | TiDB Cloud access from AWS. **Obsolete** (AWS-15): the API never connects to TiDB | closed |
| **NET-1** | VPC layout: dedicated VPC with 2 public + 2 private subnets in 2 AZs (proposed) or another layout | before provisioning |
| **DB-2** | RDS instance class, single-AZ or Multi-AZ, storage size and autoscaling limit, backup retention, Performance Insights, log export (all billable) | before provisioning |
| **DB-3** | Who is the first super-admin (name, e-mail); present at the Session Manager session to type their own password | before go-live |
| **AWS-17** | How long Render stays available after cutover, and when it is retired | before cutover |
| **DB-1** | Least-privilege accounts on RDS (section 4.2); the RDS master is never used by the app. The TiDB credentials used by Render are rotated or removed when Render is retired (G9) | before go-live |
| **E3** | Proxy chain → `TRUST_PROXY` (= 1 with AWS-4 as proposed) | before go-live |
| **E4** | Production website origins (`CORS_PUBLIC_ORIGINS`; add any custom domain) | before go-live |
| **FE-1/2/3** | Website on CloudFront: site domain and certificate; WAF, access logs and price class; when Netlify is retired ([`deploy/aws/frontend/README.md`](../../deploy/aws/frontend/README.md)) | before the website move |
| **E7 / E10** | Fast2SMS key and test number, or stay without SMS (SMS is switched off in code) | before go-live |
| **S1** | Confirm the MongoDB Atlas database user from the old exposed credential is deleted | before go-live |
| **A1** | What happens to enquiries assigned to a deactivated admin (today: kept; the count is recorded in the audit log) | business |
| **A2** | Real AMFI ARN for the mutual-fund disclaimer (`frontend/src/config/regulatory.js`) | before go-live (regulatory) |
| **A4** | Account-wide lockout threshold of 20 failures / 15 min: **approved by the owner on 2026-12-12** | closed |
| **A5** | Data retention periods for enquiries, audit rows and login attempts | business |
| **A6** | Remove `PROXY_DIAGNOSTICS` code after the AWS proxy chain is verified | after go-live |
