# 14. AWS Deployment Architecture and Guide

> ## ⚠ Status: PREPARED – NOT DEPLOYED
> No AWS resources exist for this project. Today the API still runs on **Render**, the website on **Netlify**, and the (test) database on **TiDB Cloud**. The AWS target uses a **new Amazon RDS for MySQL 8.4** database.
> The configuration files and scripts are **ready in the repository** and were rehearsed locally. Values in angle brackets (`<api-domain>`) are undecided placeholders.

| | |
|---|---|
| Base commit | `8052e44` + MySQL 8.4 CI (`0edb67e`) + RDS fresh-database changes (2026-12-17) |
| Source documents | `backend-mysql/docs/DEPLOYMENT_AWS.md` (full guide), `deploy/aws/README.md` (files and order), `PRODUCTION_CHECKLIST.md`, `ROLLBACK_RUNBOOK.md`, `ENVIRONMENT_VARIABLES.md`, `BACKUP_RESTORE.md`, `GO_LIVE_PRODUCTION.md` |
| Owner decision | 2026-12-17 (AWS-15): API on **EC2**; a **new, empty Amazon RDS for MySQL 8.4** database initialised from the migrations, **no TiDB data migrated**; website to S3 + CloudFront as a separate step after the API cutover (Netlify until then; prepared in `deploy/aws/frontend/README.md`: private S3 bucket with OAC, CloudFront response headers policy generated from `_headers`, SPA routing function, `frontend-deploy` workflow with GitHub OIDC and `production` approval) |

## 14.1 Status: code and configuration vs infrastructure

| Item | Status |
|---|---|
| App binds to `127.0.0.1`, `TRUST_PROXY`, graceful shutdown, keep-alive 65 s, `/health` with DB check, production config validation | ✅ Done in code |
| Exact API CSP, per-source login lockout, ARN placeholder removed | ✅ Done |
| `npm run check:config [-- --db]` pre-flight (no secrets printed, TLS reported) | ✅ Done |
| nginx site + default-deny, systemd unit, env templates, rsyslog/logrotate, CloudWatch agent config, alarm list, SSH hardening | ✅ Prepared in `deploy/aws/` and validated (`nginx -t`, `systemd-analyze verify`, rsyslog, logrotate) |
| Setup, secrets, deploy, rollback, migration and health-check scripts | ✅ Prepared; shellcheck clean; deploy/rollback rehearsed in a systemd container; fresh-database path rehearsed on MySQL 8.4.13 with TLS required (2026-12-17) |
| RDS: CA bundle (checksum, CI check), `db-users.sql`, `run-migrations.sh` fresh initialisation (`initialise` + snapshot confirmation) | ✅ Prepared and rehearsed |
| Backend CI on MySQL 8.0 and 8.4 | ✅ Merged (PR #12) and run on every backend change; `main` at `c72d012`: 662/662 on each, 100 % coverage |
| Least-privilege table grants (`deploy/aws/sql/app-grants.sql`) | ✅ Prepared; every API flow verified locally with exactly these grants |
| CI: deployment-config checks; release-artifact workflow | ✅ Prepared (`deploy-config-ci.yml`, `backend-release.yml`) |
| Region, account, instance type, domain, access model | ❌ Decision pending |
| VPC, subnets, security groups, RDS, EC2, Elastic IP, IAM role, Secrets Manager, CloudWatch, SNS, DNS | ❌ Not created |
| RDS accounts, initialisation, first super-admin, backup verification | ❌ Not done (needs AWS) |
| Staging environment | Not planned: direct production deployment (AWS-12 closed); replaced by zero-traffic validation on the production instance |
| Go-live runbook with approval gates; read-only production verifier | ✅ Prepared (`GO_LIVE_PRODUCTION.md`, `verify-production.sh`; verifier 23/23 against the current Render API) |

## 14.2 Target architecture

```mermaid
flowchart LR
    U[Visitor browser] -->|HTTPS| N["Netlify<br/>static site<br/>VITE_API_URL = https://api-domain"]
    U -->|HTTPS POST /api/contact<br/>CORS exact origin| X
    subgraph AWS["AWS region (decision AWS-1)"]
      subgraph EC2["EC2 Ubuntu 24.04 · Elastic IP · sg-fa-api"]
        X["nginx :443 Let's Encrypt<br/>:80 ACME + redirect"] -->|X-Forwarded-For = remote_addr<br/>TRUST_PROXY=1| A["node src/server.js<br/>127.0.0.1:5000<br/>systemd fa-api"]
        CW[CloudWatch agent]
      end
      SM[Secrets Manager] -.->|render-secrets.sh| EC2
      CW --> L[CloudWatch Logs + alarms → SNS]
    end
    subgraph PRIV["private subnets, 2 AZs · sg-rds: 3306 from sg-fa-api only"]
      T[("Amazon RDS for MySQL 8.4<br/>advisor_group_company<br/>not public · encrypted · PITR")]
    end
    A -->|TLS, cert + hostname verified<br/>against the RDS CA bundle, port 3306| T
    O[Operator] -->|SSM Session Manager<br/>no SSH| EC2
```

## 14.3 AWS resources to create

| Resource | Setting (proposed) | Decision |
|---|---|---|
| Region | `ap-south-1` is a candidate (data residency) | AWS-1 |
| VPC | 2 public subnets (EC2) + 2 private subnets (RDS) in 2 AZs; no NAT gateway | NET-1 |
| RDS for MySQL 8.4 | Private, encrypted, deletion protection, automated backups + point-in-time restore, parameter group `fa-mysql84` (`require_secure_transport=1`), CA `rds-ca-rsa2048-g1`, master password managed by RDS, log export | DB-2 |
| Security group `sg-rds` | In: 3306 from `sg-fa-api` only | – |
| EC2 | Ubuntu Server 24.04 LTS, ~2 GB RAM class (`t3.small`/`t4g.small`), gp3 20 GiB **encrypted**, IMDSv2 required | AWS-2 |
| Elastic IP | API DNS target | – |
| Security group `sg-fa-api` | In: 443, 80 (ACME + redirect). **No 22** (Session Manager), **never 5000**. Out: 443, 3306 to `sg-rds` | AWS-5 |
| IAM role `fa-api-ec2` | `AmazonSSMManagedInstanceCore`, `CloudWatchAgentServerPolicy`, `GetSecretValue` on `fa-api/prod/runtime` only | AWS-11 |
| Secrets Manager | `fa-api/prod/runtime` (`DB_USER`, `DB_PASSWORD`, optional `FAST2SMS_API_KEY`); `fa-api/prod/migration` | AWS-11 |
| CloudWatch | Log groups `/fa-api/prod/app` (90 d), `nginx-access` (30 d), `nginx-error` (90 d); metric filters and alarms (`deploy/aws/cloudwatch/alarms.md`) | AWS-10 |
| SNS | `fa-api-prod-alerts` with named e-mail subscribers | AWS-10 |
| Route 53 health check | `https://<api-domain>/health` contains `"db":"ok"` | AWS-10 |
| DNS | `A <api-domain>` → Elastic IP | AWS-3 |
| Auto-recovery alarm, Budgets alert, optional DLM EBS snapshots | – | – |
| **Not needed for the API** | Load balancer, NAT gateway, ACM, RDS Proxy (S3 only for the private release transfer) | – |

## 14.4 Amazon RDS database and accounts

* `DB_HOST` = the RDS endpoint name exactly (no IP, CNAME or alias: the certificate name is verified); `DB_PORT=3306`; `DB_SSL=true`; `DB_SSL_CA=/opt/fa-api/ca/rds-ca-bundle.pem`, installed by `setup-server.sh` from the reviewed copy in `deploy/aws/rds/` after a SHA-256 check.
* Accounts (both `REQUIRE SSL`): **migration** account with DDL on `advisor_group_company.*` and **application** account with only the table-level grants of `deploy/aws/sql/app-grants.sql`. Created by `deploy/aws/sql/db-users.sql` as the RDS master **before** the migrations; `app-grants.sql` runs **after** them (MySQL refuses table grants on missing tables). The RDS master is never used by the app.
* Fresh database: `run-migrations.sh apply` shows `No Completed Migration files Found.`, asks for `initialise`, a manual RDS snapshot and the database name, then runs the 4 migrations; migration 2 inserts the reference data (no separate seed). First super-admin: `npm run admin:create` through `fa-api-run`, password typed at hidden prompts.
* `openssl s_client -starttls mysql -verify_hostname` and `check:config -- --db` from the instance prove the path, TLS version, CA and name before the first start.

## 14.5 Why systemd instead of PM2

systemd is already part of Ubuntu (no extra npm daemon), starts at boot, loads secrets as root from a `0600` file the app user cannot read, sandboxes the process (`ProtectSystem=strict`, no capabilities, `NoNewPrivileges`, syscall filter; `systemd-analyze security` 3.6 "OK"), sends `SIGTERM` straight to Node (`ExecStart=/usr/bin/node src/server.js`), and has restart limits. PM2's cluster mode would break the in-memory rate limits anyway.

## 14.6 Deployment flow

```mermaid
flowchart TD
    A[Commit on release branch] --> B[backend-mysql-ci + secret-scan green]
    B --> C["Run backend-release with the 40-char SHA<br/>→ fa-api-SHA.tar.gz + .sha256"]
    C --> D[Copy to instance]
    D --> E["deploy-release.sh SHA tarball"]
    E -->|exit 3: new migrations| F["run-migrations.sh status / apply<br/>RDS snapshot confirmed + type DB name<br/>(fresh DB: type initialise)"]
    F --> E2["deploy-release.sh SHA tarball --migrations-applied"]
    E -->|checksum, npm ci as fa-deploy,<br/>check:config --db| G[switch symlink, restart, /health]
    E2 --> G
    G -->|healthy| H[DEPLOYED]
    G -->|unhealthy| R[automatic switch back to previous release]
```

First-time order: AWS resources incl. RDS → `db-users.sql` (RDS master) + secrets → `setup-server.sh <api-domain> <email>` (Node 22 from NodeSource, RDS CA bundle, nginx, certbot with renewal test, users, unit, logs) → edit `config.env` → `render-secrets.sh` → release (moved through a private S3 bucket with a 15-minute presigned URL, checksum checked on both sides: `RELEASE_TRANSFER.md`) → snapshot + `run-migrations.sh apply` (fresh initialisation) → `app-grants.sql` → deploy → first super_admin (`admin:create`) → verification → CloudWatch agent (`setup-cloudwatch-agent.sh`: adds `cwagent` to `adm` so it can read the logs, restarts it, checks access) → approved Netlify cutover (page 15).

## 14.7 Verification after deployment (summary)

`/health` = `{"status":"ok","db":"ok"}`; HTTP → 301; API headers include the exact CSP, `X-Frame-Options: DENY`, HSTS; bare IP refused; port 5000 closed; `check:config` without warnings; `__Host-` cookie with `Secure; HttpOnly; SameSite=Strict`; a test enquiry from the Netlify site; once: 6th enquiry from one network gets `429`, another network gets `201`. Full table: `DEPLOYMENT_AWS.md` §10.

## 14.8 Logging and monitoring

journald → rsyslog (`fa-api` lines only, unchanged JSON) → `/var/log/fa-api/app.log` (daily, 14 kept) → CloudWatch agent. Alarms: fatal errors, unhandled errors, database unavailable, sweeper failures, rate-limit spikes, nginx 5xx, status checks, CPU/memory/disk, external `/health`. Database: RDS metrics in CloudWatch (storage, CPU, memory, connections, latency), RDS event notifications, error and slow-query log export (`alarms.md`).

## 14.9 Open decisions (summary)

AWS-0 account · AWS-1 region · AWS-2 instance · AWS-3 domain · AWS-4 TLS (proposed nginx + Let's Encrypt) · AWS-5 access (proposed SSM only) · AWS-6 who deploys / later OIDC+SSM automation · AWS-7 RPO/RTO · AWS-9 incident roles · AWS-10 alerts/retention · AWS-11 rotation · AWS-12 staging (closed: none) · AWS-13 session revocation · AWS-15 database (decided: fresh RDS MySQL 8.4) · NET-1 VPC layout · DB-2 RDS class, Multi-AZ, retention · DB-3 first super-admin · AWS-17 Render retirement · DB-1 least-privilege accounts. Full register: `DEPLOYMENT_AWS.md` §12 and page 16.
