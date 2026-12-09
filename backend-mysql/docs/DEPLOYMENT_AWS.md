# AWS deployment guide (backend-mysql)

How the First Advisor Group enquiry API is meant to run on AWS: one EC2 instance behind
nginx, with a private Amazon RDS for MySQL database. **This is a plan for review, not a
record of anything built.** No AWS resources exist yet, nothing has been moved to AWS, and
several production decisions are still open (see [section 11](#11-decision-register)).

**Database today and later:**
- **Current, temporary database:** TiDB Cloud (database `advisor_group_company`). Its differences from MySQL and the read-only checks are in [database/TIDB-PRODUCTION.md](database/TIDB-PRODUCTION.md).
- **Intended future production database:** Amazon RDS for MySQL 8.4, as described in this guide.
- **Moving from TiDB Cloud to RDS** needs its own data and schema migration. That migration is not yet designed, tested or approved (section 7.8, decision **AWS-15**).

Every statement in this guide carries one of three labels:

| Label | Meaning |
|---|---|
| **Verified** | Behaviour that exists in this repository today, with the file it comes from. |
| **Proposed** | A recommended value or procedure. Not approved; change it freely. |
| **Decision needed (ID)** | Cannot be written down until the named decision is made. |

Paths are relative to `backend-mysql/` unless stated otherwise. Placeholders look like
`<api-domain>`; none of them has a decided value.

* [1. Architecture](#1-architecture)
* [2. Database accounts](#2-database-accounts)
* [3. Secrets and environment configuration](#3-secrets-and-environment-configuration)
* [4. nginx, HTTPS and proxy trust](#4-nginx-https-and-proxy-trust)
* [5. systemd service and graceful shutdown](#5-systemd-service-and-graceful-shutdown)
* [6. Backup, restore and recovery](#6-backup-restore-and-recovery)
* [7. Deployment and migration runbook](#7-deployment-and-migration-runbook)
* [8. Rollback and incident response](#8-rollback-and-incident-response)
* [9. CloudWatch logging and monitoring](#9-cloudwatch-logging-and-monitoring)
* [10. Pre-deployment checklist](#10-pre-deployment-checklist)
* [11. Decision register](#11-decision-register)

---

## 1. Architecture

| Component | Today | Target in this plan |
|---|---|---|
| Application hosting | Not on AWS; no EC2 instance exists | AWS EC2, one instance behind nginx (this section) |
| Database | TiDB Cloud, temporary | Amazon RDS for MySQL 8.4, private (this section) |
| Move between them | Not started | A separately tested and approved data and schema migration (7.8, **AWS-15**) |

The diagram shows the **target** only:

```text
 Browser (website forms, admin clients)
        │ HTTPS 443
        ▼
 ┌──────────────── VPC (<region>) ───────────────────────────────┐
 │  Public subnet                                                │
 │  ┌──────────────────────────────────────────┐                 │
 │  │ EC2  (security group sg-api)             │                 │
 │  │  nginx :443 / :80  ──►  Node API          │                 │
 │  │                        127.0.0.1:5000     │                 │
 │  │  systemd unit fa-api, user fa-api         │                 │
 │  └───────────────────┬──────────────────────┘                 │
 │                      │ MySQL over TLS, 3306                    │
 │  Private subnets     ▼                                        │
 │  ┌──────────────────────────────────────────┐                 │
 │  │ RDS for MySQL 8.4  (security group sg-db) │                 │
 │  │ not publicly accessible                   │                 │
 │  └──────────────────────────────────────────┘                 │
 └───────────────────────────────────────────────────────────────┘
   Outbound from EC2: Fast2SMS (HTTPS), AWS APIs (Secrets Manager, CloudWatch)
```

### 1.1 What the code supports (Verified)

| Fact | Source |
|---|---|
| Node.js 22 only: `engines` is `>=22 <23`; `.nvmrc` is `22`; CI runs Node 22. | `package.json`, `.nvmrc`, `.github/workflows/backend-mysql-ci.yml` |
| Listens on `HOST:PORT`. With `NODE_ENV=production` and no `HOST`, it binds `127.0.0.1`, so only a proxy on the same machine can reach it. `PORT` defaults to `5000`. | `src/config/env.js` (transform), `src/server.js` |
| Refuses to start in production unless `DB_SSL=true`, the session cookie name starts with `__Host-`, `CORS_PUBLIC_ORIGINS` holds at least one exact `https://` origin, and `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` is false. Errors name the variables, never their values. | `src/config/env.js` |
| Never reads a `.env` file when `NODE_ENV=production`; configuration must come from the process environment. | `src/config/env.js` (`loadLocalEnvFile`) |
| Database TLS: server certificate chain and hostname verified (`rejectUnauthorized: true`, `verifyIdentity: true`), TLS 1.2 minimum, CA from `DB_SSL_CA` (PEM text or a file path). Every connection sets strict SQL mode and UTC. | `src/config/database.js` |
| Checks the database (`SELECT 1`) at start and exits 1 if it is unreachable. | `src/server.js` |
| `GET /health` returns `200 {"status":"ok","db":"ok"}`, or `503 {"status":"error","db":"unavailable"}` without error details. | `src/app.js` |
| Admin sessions are stored in the database (`admin_sessions`); a restart does not log admins out. | `src/modules/auth/sessions.js`, initial schema |
| Rate limits are kept **in memory, per process**. | `src/middlewares/rateLimiters.js` |

### 1.2 Consequences

* **Single instance (Proposed, required by the code today).** Run exactly one API process
  on one EC2 instance. A second instance or process would give each its own rate-limit
  counters, multiplying the approved limits (AS8). Scaling out needs a shared rate-limit
  store first: a code change, out of scope here.
* **MySQL 8.4 (Proposed, not yet verified by tests).** The schema was reviewed for 8.4
  and nothing incompatible was found, but CI runs only `mysql:8.0`. An 8.4 CI job is
  planned (Phase 6C-4). Until it passes, treat 8.4 as unverified, or rehearse on a
  staging 8.4 instance first.
* **Node.js 22 reaches end of maintenance on 2027-04-30.** Node 24 needs the Phase 6C-4
  CI job before `engines` can be widened. Until then, install Node 22.

### 1.3 AWS resources (Proposed)

| Resource | Proposed setting | Decision |
|---|---|---|
| Region | `<region>` | **AWS-1** (`ap-south-1`, Mumbai, is a candidate for Indian customer data; not decided) |
| VPC | One public subnet for EC2; RDS DB subnet group across two private subnets in two Availability Zones (RDS requires two) | AWS-1 |
| EC2 | Ubuntu Server LTS; instance type and architecture undecided | **AWS-2** |
| EC2 disk | Encrypted EBS root volume | Proposed |
| RDS | MySQL 8.4, `Publicly accessible = No`, storage encryption with KMS (only selectable when the instance is created), deletion protection on, automated backups on | **AWS-2**, **AWS-7** |
| RDS Multi-AZ | Better availability, about double the cost | **AWS-8** |
| Elastic IP | Fixed public address for DNS, if no load balancer | **AWS-4** |
| Operator access | AWS Systems Manager Session Manager; no inbound SSH (port 22 closed) | **AWS-5** |
| Staging | Same layout, separate account or VPC, to rehearse this runbook | **AWS-12** |

### 1.4 Security groups (Proposed)

| Group | Inbound | Outbound |
|---|---|---|
| `sg-api` (EC2) | TCP 443 and 80 from the internet, or only from the load balancer's group if one is used (AWS-4). **Never 5000, never 22.** | HTTPS 443 (Fast2SMS, AWS APIs, OS updates); TCP 3306 to `sg-db` |
| `sg-db` (RDS) | TCP 3306 from `sg-api` only | none needed |

Port 5000 must stay closed even though the app binds to `127.0.0.1` in production: two
independent barriers.

---

## 2. Database accounts

### 2.1 What the code supports (Verified)

* The API, `npm run admin:create` and the session/SMS background jobs connect as
  `DB_USER` / `DB_PASSWORD`. They never use the migration account.
  (`src/config/database.js`: `createPool`, `connectionOptions`; `scripts/create-admin.js`)
* `npm run migrate`, `npm run migrate:status` and `npm run migrate:rollback` connect as
  `DB_MIGRATION_USER` / `DB_MIGRATION_PASSWORD` when both are set, otherwise as
  `DB_USER` / `DB_PASSWORD`. Setting only one of the pair is a configuration error.
  (`knexfile.js`, `scripts/migrate-rollback.js`, `src/config/database.js`:
  `buildMigrationKnexConfig`, `src/config/env.js`)
* The app needs only `SELECT, INSERT, UPDATE, DELETE`. `GET_LOCK` / `RELEASE_LOCK`
  (per-mobile SMS limit) need no extra privilege. (`src/modules/sms/service.js`)
* The migration pool uses at most 5 connections; the API pool `DB_POOL_MAX` (default 10).

### 2.2 Accounts (Proposed)

| Account | Privileges on `<db-name>` | Used by | Stored in |
|---|---|---|---|
| RDS master user | everything | creating the database and the two accounts below; **never** used by the app or migrations | Secrets Manager, managed by RDS (Proposed) |
| `fa_app` | `SELECT, INSERT, UPDATE, DELETE` | API process, `admin:create` | runtime secret (section 3) |
| `fa_migrator` | the above + `CREATE, ALTER, DROP, INDEX, REFERENCES` | migration commands only | migration secret (section 3) |

`<db-name>` must match `^[A-Za-z0-9_]+$` (`src/config/env.js`). `fa_prod` is a proposal.

One-time setup, run by an operator connected as the RDS master user over TLS from the
EC2 instance (choose strong passwords; letters and digits only avoid quoting problems in
environment files, see 3.4):

```sql
CREATE DATABASE <db-name> CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE USER 'fa_app'@'%'      IDENTIFIED BY '<generated>' REQUIRE SSL;
CREATE USER 'fa_migrator'@'%' IDENTIFIED BY '<generated>' REQUIRE SSL;

GRANT SELECT, INSERT, UPDATE, DELETE ON <db-name>.* TO 'fa_app'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES
  ON <db-name>.* TO 'fa_migrator'@'%';
```

`'%'` relies on `sg-db` to restrict who can connect. A narrower host pattern (for example
the VPC's address range) is possible; **Decision AWS-1** (network layout) first.

### 2.3 RDS parameter group (Proposed)

| Parameter | Value | Why |
|---|---|---|
| `require_secure_transport` | `1` | Refuse any non-TLS connection on the server side too. |
| `time_zone`, `sql_mode` | leave default | The app sets `time_zone='+00:00'` and its strict `sql_mode` on every connection (Verified, `src/config/database.js`). |
| `max_connections` | instance-class default | Must exceed `DB_POOL_MAX` + 5 (migrations) + operator sessions. The defaults (10 + 5) are far below any class's limit. |

### 2.4 TLS to RDS (Proposed)

* Download the RDS CA bundle (`global-bundle.pem`, or the bundle for `<region>`) from
  AWS's RDS trust store, check it, and install it at `/etc/fa-api/rds-ca.pem`, owner
  root, mode `0644`.
* Set `DB_SSL=true`, `DB_SSL_CA=/etc/fa-api/rds-ca.pem`.
* Set `DB_HOST` to the RDS **endpoint hostname**, never an IP address: the certificate
  check matches the hostname (Verified: `rejectUnauthorized: true` and `verifyIdentity: true`
  in `src/config/database.js`; an IP address or a name not on the certificate is refused).
* Note the CA's expiry date in the runbook's calendar (AWS rotates RDS CAs).

---

## 3. Secrets and environment configuration

### 3.1 What the code supports (Verified)

The application reads configuration **only from environment variables**. It has no AWS
SDK and does not call Secrets Manager itself (`package.json` dependencies). Secrets must
therefore be placed in the process environment before Node starts.

### 3.2 Approach (Proposed)

* Store secrets in AWS Secrets Manager, read by the EC2 instance role.
* At deploy time a root-only step renders them into a file that systemd loads with
  `EnvironmentFile=` (section 5). The application user cannot read the file; systemd
  reads it as root and passes the values to the process.
* Non-secret settings live in a separate, readable file, so they can be reviewed
  without exposing secrets.

| File | Owner, mode | Contents |
|---|---|---|
| `/etc/fa-api/config.env` | root, `0644` | non-secret variables (3.3) |
| `/etc/fa-api/secrets.env` | root, `0600` | `DB_USER`, `DB_PASSWORD`, `FAST2SMS_API_KEY` |
| `/etc/fa-api/rds-ca.pem` | root, `0644` | RDS CA bundle (public, not a secret) |
| migration credentials | **not on disk** between deployments | see 7.3 |

Proposed secret names (JSON key/value secrets):

| Secret | Keys | Readable by |
|---|---|---|
| `fa-api/<env>/runtime` | `DB_USER`, `DB_PASSWORD`, `FAST2SMS_API_KEY` | EC2 instance role |
| `fa-api/<env>/migration` | `DB_MIGRATION_USER`, `DB_MIGRATION_PASSWORD` | **Decision AWS-11**: instance role, or only operators' own roles |

The instance role gets `secretsmanager:GetSecretValue` on those ARNs only (and
`kms:Decrypt` if a customer-managed key encrypts them). Never put secret values in the
systemd unit, user data, AMIs, shell history, Git, tickets or chat.

**Rotation (Decision AWS-11).** The API reads its password once at start. A rotated
`fa_app` password takes effect only after `secrets.env` is re-rendered and the service
restarted. Automatic Secrets Manager rotation would break the API until then, so it
should stay off unless a re-render-and-restart step is built. Proposed: manual rotation
(change the password in MySQL and the secret, re-render, restart, verify `/health`).

### 3.3 Production variables

| Variable | Production value | Status |
|---|---|---|
| `NODE_ENV` | `production` | Verified requirement (enables the production checks, and the migration commands refuse to run without it) |
| `PORT` | `5000` (default) | Proposed |
| `HOST` | leave unset → `127.0.0.1` | Verified default |
| `LOG_LEVEL` | `info` (default) | Proposed |
| `TRUST_PROXY` | `1` (nginx only), `2` (load balancer + nginx), `3` (CDN + load balancer + nginx) | **Decision E3 / AWS-4**; see 4.3 |
| `DB_HOST` | RDS endpoint hostname | AWS-2 |
| `DB_PORT` | `3306` | Proposed |
| `DB_NAME` | `<db-name>` | Proposed `fa_prod` |
| `DB_USER`, `DB_PASSWORD` | `fa_app` and its password | secret |
| `DB_MIGRATION_USER`, `DB_MIGRATION_PASSWORD` | `fa_migrator`; **not** in the service environment | secret, see 7.3 |
| `DB_SSL` | `true` | Verified requirement |
| `DB_SSL_CA` | `/etc/fa-api/rds-ca.pem` (use a path: systemd environment files cannot hold multi-line PEM text) | Proposed |
| `DB_POOL_MAX` | `10` (default) | Proposed |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | `false` (refused in production) | Verified requirement |
| `SESSION_COOKIE_NAME` | default `__Host-fa_admin_sid` | Verified requirement (`__Host-` prefix) |
| `CORS_PUBLIC_ORIGINS` | exact website origins, `https://` only, comma-separated | **Decision E4** (required; the API will not start without it) |
| `CORS_ADMIN_ORIGINS` | empty (no admin web UI exists) | Verified current state |
| `FAST2SMS_API_KEY` | production key, or empty to record every SMS as `skipped/no_api_key`. Ignored while SMS is switched off in code (`SECURITY.sms.sendingEnabled = false`): every SMS is then recorded as `skipped/sms_disabled` | **Decision E7/E10** |

### 3.4 Environment file format (Proposed)

systemd `EnvironmentFile=` takes one `NAME=value` per line. Avoid quotes, spaces and `$`
in values; generated passwords of letters and digits avoid every quoting issue. The
render step must write the file with `umask 077`, write to a temporary file in
`/etc/fa-api/`, then rename it into place.

---

## 4. nginx, HTTPS and proxy trust

### 4.1 What the code supports (Verified)

| Fact | Source |
|---|---|
| `TRUST_PROXY` (integer 0–10) is passed to Express `trust proxy`: the number of proxies whose `X-Forwarded-For` entry is trusted. `req.ip` drives the per-IP limits on public enquiries (5 / 10 min) and admin login (10 / 15 min), audit rows and login records. | `src/config/env.js`, `src/app.js`, `src/middlewares/rateLimiters.js`, `src/modules/audit/repository.js` |
| JSON body limits: 16 kB on the public enquiry routes (status: provisional), 50 kB on admin routes; larger bodies get the app's own `413`. | `src/config/security.js`, `src/routes/public.js`, `src/routes/admin.js` |
| `helmet` sends `Strict-Transport-Security` and a `default-src 'none'` content security policy; `X-Powered-By` is off. | `src/app.js` |
| The session cookie is `HttpOnly`, `SameSite=Strict`, `Path=/`, and `Secure` for a `__Host-` name. The browser only returns it over HTTPS. | `src/modules/auth/routes.js` |
| The app does not read `X-Forwarded-Proto` or `X-Forwarded-Host`. | no use of `req.secure`, `req.protocol` or `req.hostname` in `src/` |
| Node's HTTP keep-alive timeout is left at its default (5 s); the code does not configure it. | `src/server.js` |

### 4.2 TLS termination (Decision AWS-4)

| Option | Certificate | `TRUST_PROXY` |
|---|---|---|
| A. nginx on EC2 terminates TLS | Let's Encrypt via certbot, renewed automatically | `1` |
| B. Application Load Balancer terminates TLS, forwards to nginx | AWS Certificate Manager | `2` |
| C. CloudFront + ALB + nginx | ACM | `3` |

The examples below assume **option A**. Changing the option changes `TRUST_PROXY` **and**
the `X-Forwarded-For` line together.

### 4.3 Why `TRUST_PROXY` and `X-Forwarded-For` must match

Express reads `X-Forwarded-For` from the right and skips `TRUST_PROXY` hops.

* **Too low:** every visitor appears as the proxy's address and shares one rate-limit
  bucket (the whole internet gets 5 enquiries per 10 minutes).
* **Too high, or nginx passes a client-supplied header through:** a client can choose
  its own `req.ip` and evade the limits.

| Option | nginx line | `TRUST_PROXY` |
|---|---|---|
| A (nginx only) | `proxy_set_header X-Forwarded-For $remote_addr;` (replaces anything the client sent) | `1` |
| B / C | `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and `sg-api` open to the load balancer only | `2` / `3` |

**Verification after go-live (Proposed):** send 6 enquiries from one network. The 6th
must get `429`, and a request from a different network must still get `201`.

### 4.4 Sample nginx site (Proposed, option A)

`/etc/nginx/sites-available/fa-api`:

```nginx
# HTTP: only for the ACME challenge and a redirect.
server {
    listen 80;
    listen [::]:80;
    server_name <api-domain>;
    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    # HTTP/2 is optional; its directive differs between nginx versions, so it is left out.
    server_name <api-domain>;

    ssl_certificate     /etc/letsencrypt/live/<api-domain>/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/<api-domain>/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    server_tokens off;
    # Slightly above the app's largest JSON limit (50 kB), so the app answers with its
    # own JSON 413 for oversized bodies instead of an nginx HTML page.
    client_max_body_size 64k;

    location / {
        proxy_pass http://127.0.0.1:5000;
        # No upstream keep-alive (no "keepalive" directive, HTTP/1.0 to upstream, the
        # nginx default): Node's 5 s idle timeout would otherwise cause sporadic 502s.
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $remote_addr;   # option A only, see 4.3
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 5s;
        proxy_read_timeout    60s;   # CSV export streams; adjust after staging tests
    }
}
```

* Do **not** add HSTS or CSP headers in nginx: the app already sends them (duplicates
  confuse browsers).
* Validate with `nginx -t` before every reload.
* Certificate renewal: certbot's systemd timer; renewals must reload nginx
  (`--deploy-hook "systemctl reload nginx"`).
* Default server: add a catch-all server that rejects requests for unknown host names
  (`return 444;`), so the API answers only on `<api-domain>`.

---

## 5. systemd service and graceful shutdown

### 5.1 What the code supports (Verified)

* `SIGTERM` or `SIGINT` starts a graceful shutdown: stop both 60 s background jobs, stop
  accepting connections, finish in-flight requests, wait for SMS sends in progress,
  close the database pool, exit `0`. (`src/server.js`, `src/lib/lifecycle.js`)
* The shutdown is capped at `SHUTDOWN_TIMEOUT_MS` = 10 s; past that it logs
  `graceful shutdown timed out; forcing exit` and exits `1`.
* An uncaught exception or unhandled rejection is logged (error class, code and stack
  frames only) and then runs the same shutdown, exiting `1`.
* Invalid configuration: prints the variable names and exits `1`. Database unreachable
  at start: logs `startup failed`, exits `1`.
* Signals must reach Node directly. Start `node src/server.js`, not `npm start`: in
  Phase 6A, stopping the `npm` process could leave the server running.

### 5.2 Server layout (Proposed)

| Path | Purpose |
|---|---|
| `/opt/fa-api/releases/<git-sha>/` | one directory per release: the contents of `backend-mysql/` plus `node_modules` from `npm ci --omit=dev` |
| `/opt/fa-api/current` | symlink to the live release |
| `/etc/fa-api/` | configuration (section 3) |
| system user `fa-api` | no login shell, no home directory contents, owns nothing under `/etc/fa-api` |

Release directories are owned by root and only readable by `fa-api`. The app writes no
files (logs go to stdout; Verified: no file writes in `src/`).

How the code reaches the server (Git checkout of a tagged commit, or a build artifact
from S3) is **Decision AWS-6**. Either way, deploy a specific commit that passed CI,
never a moving branch.

`argon2` is a native module. Its prebuilt binary must match the instance's CPU
architecture (AWS-2); `npm ci --omit=dev` on the instance (or on an identical build
machine) handles this. Verify on staging.

### 5.3 Sample unit (Proposed)

`/etc/systemd/system/fa-api.service`:

```ini
[Unit]
Description=First Advisor Group enquiry API
After=network-online.target
Wants=network-online.target
# Stop restarting after 5 failures in 5 minutes (for example, bad configuration).
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Type=simple
User=fa-api
Group=fa-api
WorkingDirectory=/opt/fa-api/current
EnvironmentFile=/etc/fa-api/config.env
EnvironmentFile=/etc/fa-api/secrets.env
ExecStart=/usr/bin/node src/server.js

# Graceful shutdown: the app gives up after 10 s, so allow longer before SIGKILL.
KillSignal=SIGTERM
TimeoutStopSec=20
Restart=on-failure
RestartSec=5

# Logs (see section 9.2 for the file variant).
StandardOutput=journal
StandardError=journal
SyslogIdentifier=fa-api

# Hardening
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
UMask=0077

[Install]
WantedBy=multi-user.target
```

* `ExecStart` path: `/usr/bin/node` assumes Node 22 is installed system-wide (for example
  from the NodeSource packages). The installation method is part of **Decision AWS-2**.
* `MemoryDenyWriteExecute` must **not** be set: V8's JIT needs writable executable memory.
* After any change: `systemctl daemon-reload`, then `systemctl restart fa-api`.
* `systemctl stop fa-api` sends `SIGTERM`; a clean stop logs `shutdown complete` and
  exits 0.

---

## 6. Backup, restore and recovery

Nothing here is configured yet. All settings are **Proposed** and the targets are
**Decision AWS-7**.

### 6.1 Backups

| Item | Proposal |
|---|---|
| RDS automated backups | On. Retention `<n>` days (1–35; AWS-7). Enables point-in-time restore. |
| Manual snapshot before every migration | Always, named `fa-prod-pre-<git-sha>`. Manual snapshots are kept until deleted. |
| Encryption | KMS storage encryption (chosen when the instance is created); snapshots inherit it. |
| Deletion protection | On; a final snapshot when deleting. |
| Cross-region snapshot copies | **Decision AWS-7** (cost and data-residency trade-off). |
| Recovery targets | RPO (acceptable data loss) and RTO (acceptable downtime): **Decision AWS-7**. |

Backups and snapshots contain customer data (names, mobile numbers, emails, messages).
Who may restore or share them, and how long they are kept, follows the data-retention
decisions (design §4.12 / §10.3). The legacy MongoDB data no longer exists (**P1**
closed: the Atlas cluster was deleted).

### 6.2 Restore (Proposed procedure)

RDS restores always create a **new** DB instance; the old one is untouched.

1. Choose the restore point: a manual snapshot, or a point in time.
2. Restore to a new instance with the same parameter group, subnet group, `sg-db`,
   encryption and deletion protection.
3. Before switching, export any enquiries received after the restore point (they will
   not be in the restored copy): as a super_admin,
   `GET /api/v1/admin/enquiries/export?from=<restore point, ISO 8601>` (Verified route,
   README "CSV export"). The file contains PII: handle it as design §10.3 requires.
4. Point `DB_HOST` in `config.env` at the new endpoint hostname, restart `fa-api`,
   check `/health`.
5. Re-enter the exported enquiries as agreed (a manual business process; no import tool
   exists, Verified).
6. Keep the old instance until the restore is confirmed, then delete it with a final
   snapshot.

### 6.3 Restore drill (Proposed)

Before go-live and then every `<interval>` (AWS-7): restore the latest snapshot to a
temporary instance, run `npm run migrate:status` against it (expect no pending
migrations), check table row counts, then delete the temporary instance. Record the
time taken; it is the realistic RTO.

---

## 7. Deployment and migration runbook

### 7.1 Migration safety built into the code (Verified)

| Fact | Source |
|---|---|
| Every migration command requires `NODE_ENV` to be set explicitly to `development`, `test` or `production`; otherwise it refuses before connecting. | `knexfile.js`, `src/db/rollback.js` |
| Production is a **protected** target, as is any target with `DB_SSL=true` or a non-loopback `DB_HOST`. | `src/db/rollback.js` |
| `npm run migrate:rollback` rolls back one batch only. On a protected target it needs `--confirm-production-rollback=<DB_NAME>`, and it never rolls back a batch containing the initial schema (whose `down()` drops every table). | `scripts/migrate-rollback.js`, `src/db/rollback.js` |
| Raw `knex migrate:rollback` and `knex migrate:down` through `knexfile.js` are refused on protected targets. | `knexfile.js` |
| Knex's lock table prevents two migration runs at once. | Knex (`knex_migrations_lock`) |
| `npm run migrate` and `migrate:status` print Knex's own error output on failure (stack traces and host:port, never passwords). | known limitation |

**Production policy (Proposed): never roll back a migration in production.** Fix forward
with a new migration, or restore from the pre-migration snapshot (6.2).

### 7.2 First deployment (Proposed)

1. Provision the resources in section 1 (out of scope for this repository).
2. Create the database and accounts (2.2); install the CA bundle (2.4).
3. Create the secrets (3.2) and render `config.env` / `secrets.env`.
4. Install Node 22, nginx and certbot; create the `fa-api` user; deploy the release
   (7.4 steps 1–3).
5. Run migrations (7.3). Expected: 3 migrations applied, none pending.
6. Create the first super_admin (7.5).
7. Enable and start the service; configure nginx and the certificate.
8. Verify (7.6). Cutover of the website forms is a separate step (7.7).

### 7.3 Running migrations (Proposed)

Migrations run on the EC2 instance as `fa_migrator`, with the same configuration as the
service, but the migration password is never added to the service's environment:

1. Take a manual snapshot `fa-prod-pre-<git-sha>` and wait until it is **available**.
2. Write the migration credentials to a temporary root-only file, for example
   `/run/fa-api-migrate/migration.env` (`umask 077`, contents
   `DB_MIGRATION_USER=…` / `DB_MIGRATION_PASSWORD=…` from the migration secret).
3. Run the command as the `fa-api` user with all three environment files, for example:

   ```bash
   sudo systemd-run --uid=fa-api --gid=fa-api --wait --pipe --collect \
     -p WorkingDirectory=/opt/fa-api/releases/<git-sha> \
     -p EnvironmentFile=/etc/fa-api/config.env \
     -p EnvironmentFile=/etc/fa-api/secrets.env \
     -p EnvironmentFile=/run/fa-api-migrate/migration.env \
     /usr/bin/npm run migrate:status
   ```

   Repeat with `migrate` to apply, then `migrate:status` again.
4. Delete the temporary file (`shred -u`, then remove the directory).

This command form has not been run anywhere yet: rehearse it on staging (**AWS-12**).

### 7.4 Routine release (Proposed)

1. Pick a commit on the release branch whose `backend-mysql-ci` and `secret-scan` runs
   passed. Record its SHA.
2. Unpack it into `/opt/fa-api/releases/<git-sha>/`.
3. In that directory: `npm ci --omit=dev` (as a build user, not `fa-api`; no `.env`
   files are copied).
4. Does the release add migrations (compare `src/db/migrations/` with the live release)?
   * **No:** continue.
   * **Yes:** check each new migration is backwards compatible with the currently
     running code (additive changes only: new tables or nullable columns; no renames or
     drops of anything the old code uses). Then run 7.3 **before** switching. A
     non-compatible change needs its own plan and maintenance window.
5. Switch: `ln -sfn /opt/fa-api/releases/<git-sha> /opt/fa-api/current`, then
   `systemctl restart fa-api`. Requests arriving during the few seconds of restart get
   `502` from nginx (single instance, no zero-downtime deploy).
6. Verify (7.6). If it fails, roll back (8.1).
7. Keep the last `<n>` releases (Proposed: 3); delete older directories.

### 7.5 First super_admin (Proposed)

`npm run admin:create` asks for the password at a hidden prompt and needs a terminal. It
refuses if a super_admin already exists (Verified, `scripts/create-admin.js`). It
connects as `DB_USER` (`fa_app`), which is enough. Run it once, in a Session Manager
shell:

```bash
sudo systemd-run --uid=fa-api --gid=fa-api --pty --wait --collect \
  -p WorkingDirectory=/opt/fa-api/current \
  -p EnvironmentFile=/etc/fa-api/config.env \
  -p EnvironmentFile=/etc/fa-api/secrets.env \
  /usr/bin/node scripts/create-admin.js
```

### 7.6 Verification after any deployment (Proposed)

| Check | Expected |
|---|---|
| `systemctl status fa-api` | active (running) |
| journal | `server started` with `host` `127.0.0.1`, `port` 5000; no `fatal` lines |
| `curl -s https://<api-domain>/health` | `{"status":"ok","db":"ok"}` |
| `curl -sI http://<api-domain>/` | `301` to HTTPS |
| `curl -s https://<api-domain>/` | `Backend Running` |
| Port 5000 from outside | connection refused or timed out |
| `curl -s -o /dev/null -w '%{http_code}' https://<api-domain>/api/contact` | `401` |
| Admin login over HTTPS | `Set-Cookie: __Host-fa_admin_sid=…; Secure; HttpOnly; SameSite=Strict` |
| One test enquiry from an allowed website origin | `201`; appears in the admin list |
| SMS (only if E7/E10 decided) | test enquiry to the agreed test number; `sms_notifications` row `sent` |

Test enquiries create real records: mark and handle them as agreed for the go-live test.

### 7.7 Cutover from the legacy backend (Completed; kept as a release outline)

The cutover from the legacy MongoDB backend is done and that backend is permanently
retired (code removed, Render service and Atlas cluster deleted). The steps below remain
valid for pointing the frontend at a new API URL, for example when moving to AWS.

1. Decisions **E4** and (if SMS is wanted) **E7/E10** made; the API verified (7.6).
2. Build the frontend with `VITE_API_URL=https://<api-domain>` (no trailing slash).
   Both forms (`frontend/src/components/Contactus.jsx`,
   `frontend/src/components/ContactUs/Getintouch.jsx`) read it through the shared client
   `frontend/src/lib/enquiryApi.js`. There is **no fallback**: if the variable is missing
   or invalid, every enquiry submission fails with a configuration error, and visitors are
   asked to call the helpline. Check the built bundle for the new URL before publishing.
3. Publish the frontend. Record the time it went live (useful when reading logs).
4. Watch `enquiry received` logs and the admin list.
5. Historical: the legacy backend and its MongoDB data were kept for a rollback window
   (**P3**) and then deleted (**P1**). Neither exists any more.

### 7.8 Moving the database from TiDB Cloud to RDS (Decision needed, AWS-15)

The database currently runs on TiDB Cloud as a temporary arrangement. Moving it to RDS for
MySQL 8.4 is **a separate project**: it has not been designed, tested or approved, and
nothing in sections 7.2–7.7 covers it. It needs its own written plan, a rehearsal on
staging (**AWS-12**) and explicit approval before any production data moves. The plan has
to answer at least:

* **Schema:** build the RDS schema with this repository's migrations, or copy it from
  TiDB. Either way, `knex_migrations` on RDS must match the schema exactly.
* **Rules TiDB does not enforce:**
  * The four CHECK constraints are absent on TiDB (`database/TIDB-PRODUCTION.md`, section 2), but MySQL enforces them.
  * Count existing rows that would break them (`TIDB-PRODUCTION.md`, section 4.3) before copying; the copy fails on any such row.
  * The same applies to foreign keys if TiDB's enforcement was off (section 4.4).
* **Data copy:**
  * Which tool, and which tables (enquiries, notes, SMS outbox, admins, access grants, sessions, audit).
  * `AUTO_INCREMENT` values; character set and collation.
  * Times stay in UTC.
* **Verification:** row counts and checksums per table, and the application checks in 7.6.
* **Cutover:**
  * Write freeze or downtime window.
  * Change `DB_HOST`, `DB_SSL_CA` and credentials (3.3).
  * Restart the service.
  * Admin sessions may need to log in again.
* **Rollback:** how to return to TiDB Cloud if RDS fails, and for how long TiDB stays available.

---

## 8. Rollback and incident response

### 8.1 Application rollback (Proposed)

If the new release is faulty and **no migration ran**, or the migrations are compatible
with the previous code:

```bash
ln -sfn /opt/fa-api/releases/<previous-sha> /opt/fa-api/current
systemctl restart fa-api
```

Then run 7.6.

### 8.2 Database problems (Proposed)

| Situation | Action |
|---|---|
| A migration failed part-way | MySQL DDL is not transactional: inspect `migrate:status` and the schema. Fix forward with a corrected migration, or restore the pre-migration snapshot (6.2). Do not run the rollback command. |
| A migration succeeded but the release is bad and the old code is incompatible | Fix forward, or restore the snapshot (6.2), which loses changes made since; export them first (6.2 step 3). |
| The guarded `npm run migrate:rollback -- --confirm-production-rollback=<DB_NAME>` | Last resort, for a non-initial batch only, after a fresh snapshot, decided by the owner of the data. It refuses any batch containing the initial schema. |

### 8.3 Rolling back to the legacy backend (Unavailable)

**Not possible.** The legacy MongoDB backend has been permanently retired: its code was
removed from the repository and its Render service and MongoDB Atlas cluster were
deleted, so there is no service or database to roll back to. Do not rebuild the frontend
with the old Render URL or redeploy a pre-cutover build: enquiries would fail. Fix forward
in this backend (8.1, 8.2). The rollback window (**P3**) and the D7 hand-off are closed.

### 8.4 Incident response (Proposed)

| Symptom | First checks |
|---|---|
| `/health` returns `503` | RDS status and events; security groups; `DB_HOST`; CA file present; `journalctl -u fa-api` for `health check: database unavailable` |
| `502` from nginx | `systemctl status fa-api`; journal for `startup failed` or `unexpected process error`; start limit reached? (`systemctl reset-failed fa-api` after fixing the cause) |
| Service will not start | the journal names any invalid variables (names only); `nginx -t` for nginx |
| Many `429` responses | check `TRUST_PROXY` against the proxy chain (4.3) before anything else |
| SMS not arriving | `sms send failed` / `sms dispatch error` logs; `sms_notifications` statuses; Fast2SMS account |

**Suspected credential exposure (Proposed):**

* **`fa_app` or `fa_migrator`:** change the password in MySQL and in Secrets Manager,
  re-render, restart, verify.
* **Fast2SMS key:** revoke and reissue it in the Fast2SMS account, update the secret,
  re-render, restart.
* **Admin accounts:** sessions are rows in `admin_sessions`. How to end every session in
  an emergency (for example deleting those rows as `fa_migrator`) has not been designed
  or tested: **Decision AWS-13**.

Severity levels, who is called, and customer communication: **Decision AWS-9**.

---

## 9. CloudWatch logging and monitoring

### 9.1 What the logs contain (Verified)

* pino JSON, one object per line, on stdout. Fields include `level` (number: 30 info,
  40 warn, 50 error, 60 fatal), `time`, `msg`, and per-request `reqId`, `method`, `path`
  (no query string), `status`, `ms`. (`src/lib/logger.js`, `src/middlewares/httpLogger.js`)
* Redacted (`[REDACTED]`): authorization headers, cookies, CSRF headers, `Set-Cookie`,
  request bodies, and any `password`, `password_hash`, `DB_PASSWORD`,
  `DB_MIGRATION_PASSWORD`, `apiKey`, `mobile`, `email`, `name`, `full_name`,
  `subject`, `message` field one level deep. Errors are logged as class, code and stack
  frames only. The public rate-limit warning logs a per-process HMAC of the IP, never
  the IP.

Messages useful for alerts (Verified, exact `msg` text):

| `msg` | Level | Source |
|---|---|---|
| `startup failed` | fatal | `src/server.js` |
| `unexpected process error` | fatal | `src/lib/lifecycle.js` |
| `graceful shutdown timed out; forcing exit` | error | `src/lib/lifecycle.js` |
| `shutdown failed` | error | `src/lib/lifecycle.js` |
| `unhandled error` | error | `src/middlewares/errorHandler.js` |
| `csv export failed mid-stream` | error | `src/modules/enquiries/export.js` |
| `health check: database unavailable` | warn | `src/app.js` |
| `session sweeper failed`, `sms outbox sweeper failed` | warn | `src/jobs/` |
| `sms send failed`, `sms dispatch error`, `sms sweeper: dispatch error`, `sms sweeper: sending rows marked failed/unknown_outcome` | warn | `src/modules/sms/service.js` |
| `public enquiry rate limit exceeded` | warn | `src/middlewares/rateLimiters.js` |
| `enquiry received` | info | `src/routes/public.js` |

### 9.2 Shipping logs (Proposed)

The CloudWatch agent collects log **files**. Proposed: let systemd write the service
output to a file the agent tails.

* In the unit: `StandardOutput=append:/var/log/fa-api/app.log` and
  `StandardError=append:/var/log/fa-api/app.log` (directory owned by root, `0750`,
  readable by the agent).
* logrotate for that file with `copytruncate` (systemd keeps the file open).
* CloudWatch agent: file `/var/log/fa-api/app.log` → log group `/fa-api/<env>/app`;
  nginx access and error logs → `/fa-api/<env>/nginx`.
* Log group retention: `<n>` days (**Decision AWS-10**; 30–90 is typical).
* Instance role: `CloudWatchAgentServerPolicy`.

### 9.3 Alarms (Proposed)

All alarms notify one SNS topic; subscribers are **Decision AWS-10**.

| Alarm | Source |
|---|---|
| Any `fatal` line | metric filter `{ $.level >= 60 }` on the app log group |
| `unhandled error` rate | metric filter `{ $.msg = "unhandled error" }`, threshold after a week of normal traffic |
| `/health` failing from outside | Route 53 health check or a CloudWatch Synthetics canary on `https://<api-domain>/health` (**AWS-10**, cost) |
| SMS failures | metric filter `{ $.msg = "sms send failed" }` |
| Rate-limit spikes | metric filter `{ $.msg = "public enquiry rate limit exceeded" }` (high values may mean a wrong `TRUST_PROXY`) |
| EC2 | `StatusCheckFailed`, with EC2 auto-recovery |
| RDS | `CPUUtilization`, `FreeStorageSpace`, `FreeableMemory`, `DatabaseConnections` |
| TLS certificate | expiry warning (certbot failure email, or ACM's own expiry notices) |

---

## 10. Pre-deployment checklist

Tick every item before the first production deployment.

**Decisions and security**

- [ ] **S1** done: the MongoDB credential exposed in Git history can no longer be used.
      The Atlas cluster is deleted; confirm the old database user (an Atlas project-level
      object) is deleted as well (independent of AWS).
- [ ] Every decision in section 11 marked "before go-live" is made and written down.

**Code**

- [ ] Deployed commit passed `backend-mysql-ci` and `secret-scan`.
- [ ] MySQL 8.4 verified (Phase 6C-4 CI job, or a full test run against a staging 8.4
      instance).
- [ ] Node version decided (22 now; 24 after Phase 6C-4).

**AWS**

- [ ] RDS: not public, encrypted, deletion protection, automated backups, parameter
      group with `require_secure_transport=1`.
- [ ] Security groups as in 1.4: no 22, no 5000, 3306 only from `sg-api`.
- [ ] Accounts `fa_app` and `fa_migrator` with `REQUIRE SSL`; master user stored and
      not used by the app.
- [ ] Secrets in Secrets Manager; instance role limited to them; `secrets.env` root
      `0600`; no secrets in the unit, user data or AMI.
- [ ] CA bundle installed; `DB_HOST` is the endpoint hostname.

**Server**

- [ ] `fa-api` system user; unit installed; `ExecStart` runs `node` directly.
- [ ] nginx config passes `nginx -t`; HTTP redirects; certificate renewal tested
      (`certbot renew --dry-run`).
- [ ] `TRUST_PROXY` matches the proxy chain and the `X-Forwarded-For` line (4.3).
- [ ] Logs reach CloudWatch; retention set; alarms created and a test notification
      received.

**Data**

- [ ] Restore drill done once (6.3); time recorded.
- [ ] Manual snapshot taken right before the first migration.
- [ ] Migrations applied; `migrate:status` shows none pending.
- [ ] If production data already exists on TiDB Cloud: the TiDB Cloud → RDS migration (7.8,
      **AWS-15**) is planned, rehearsed on staging and approved, and its verification passed.
- [ ] First super_admin created; its password is held as agreed.

**Go-live**

- [ ] Verification table (7.6) all green.
- [ ] Frontend built with `VITE_API_URL`; built bundle checked.
- [ ] Rollback path (8.1) understood by whoever deploys; rollback to the legacy backend
      (8.3) is not available.

---

## 11. Decision register

Nothing in this table is decided unless it is marked **Closed**. "Before go-live" items
block the first production deployment.

| ID | Decision | Affects | Needed |
|---|---|---|---|
| **S1** | Make the MongoDB Atlas credential exposed in Git history unusable. Cluster0 is deleted; confirm the old database user is deleted from the Atlas project | security | before go-live (do first) |
| **P5** | Whether to rewrite Git history to remove that file | security | later |
| **P1** | Retention and eventual deletion of the legacy MongoDB data. **Closed:** the Atlas cluster and its data were deleted | 7.7, 6.1 | done |
| **P3** | Length of the rollback window to the legacy backend. **Closed:** the legacy backend and Render service were deleted; no rollback | 7.7, 8.3 | done |
| **E3** | Proxy chain → `TRUST_PROXY` value (same as AWS-4) | 3.3, 4 | before go-live |
| **E4** | Production website origins (`CORS_PUBLIC_ORIGINS`) | 3.3 | before go-live (the API will not start without them) |
| **E7 / E10** | Production Fast2SMS key and the test mobile number; or go live without SMS (rows recorded as skipped) | 3.3, 7.6 | before go-live |
| **16 kB** | Confirm the provisional 16 kB public body limit as final | 4.1 | before go-live |
| **AWS-1** | Region and network layout (VPC, subnets, host pattern for DB users) | 1, 2.2 | before provisioning |
| **AWS-2** | EC2 instance type and CPU architecture, OS version, Node installation method; RDS instance class and storage | 1.3, 5 | before provisioning |
| **AWS-3** | API domain name and DNS provider (`<api-domain>`) | 4, 7.7 | before provisioning |
| **AWS-4** | TLS termination: nginx + certbot, ALB + ACM, or CloudFront (sets `TRUST_PROXY`) | 1.4, 4 | before provisioning |
| **AWS-5** | Operator access: Session Manager only (no SSH)? Who has access? | 1.3 | before provisioning |
| **AWS-6** | How releases reach the server (Git checkout or S3 artifact) and who deploys | 5.2, 7.4 | before go-live |
| **AWS-7** | Backup retention, RPO, RTO, cross-region copies, restore-drill interval | 6 | before go-live |
| **AWS-8** | RDS Multi-AZ or single-AZ | 1.3 | before provisioning |
| **AWS-9** | Incident severity levels, on-call contacts, customer communication | 8.4 | before go-live |
| **AWS-10** | Log retention, alarm recipients, external health check (Route 53 or Synthetics) | 9 | before go-live |
| **AWS-11** | Secret rotation approach; whether the instance role may read the migration secret | 3.2 | before go-live |
| **AWS-12** | Staging environment for rehearsals (strongly recommended) | 1.3, 7.3 | before go-live |
| **AWS-13** | Emergency procedure to end all admin sessions | 8.4 | before go-live |
| **AWS-14** | Node 24 and MySQL 8.4 verification (Phase 6C-4, a CI workflow change) | 1.2 | before go-live |
| **AWS-15** | Plan, tool, rehearsal and approval for moving the database from TiDB Cloud (temporary) to RDS for MySQL 8.4 | 7.8 | before moving production data to RDS |
