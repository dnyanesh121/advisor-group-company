# 14. AWS Deployment Architecture and Guide

> ## ⚠ Status: PREPARED – NOT DEPLOYED
> No AWS resources exist for this project. The API still runs on **Render**, the website on **Netlify**, and the database on **TiDB Cloud**.
> The configuration files and scripts are **ready in the repository** and were rehearsed locally. Values in angle brackets (`<api-domain>`) are undecided placeholders.

| | |
|---|---|
| Base commit | `3353a37` + AWS-readiness changes (2026-12-12) |
| Source documents | `backend-mysql/docs/DEPLOYMENT_AWS.md` (full guide), `deploy/aws/README.md` (files and order), `PRODUCTION_CHECKLIST.md`, `ROLLBACK_RUNBOOK.md`, `ENVIRONMENT_VARIABLES.md`, `BACKUP_RESTORE.md`, `database/TIDB-PRODUCTION.md` |
| Owner decision | Keep **TiDB Cloud** as the database (no RDS); move only the API from Render to **EC2**; keep **Netlify** for the website |

## 14.1 Status: code and configuration vs infrastructure

| Item | Status |
|---|---|
| App binds to `127.0.0.1`, `TRUST_PROXY`, graceful shutdown, keep-alive 65 s, `/health` with DB check, production config validation | ✅ Done in code |
| Exact API CSP, per-source login lockout, ARN placeholder removed | ✅ Done |
| `npm run check:config [-- --db]` pre-flight (no secrets printed, TLS reported) | ✅ Done |
| nginx site + default-deny, systemd unit, env templates, rsyslog/logrotate, CloudWatch agent config, alarm list, SSH hardening | ✅ Prepared in `deploy/aws/` and validated (`nginx -t`, `systemd-analyze verify`, rsyslog, logrotate) |
| Setup, secrets, deploy, rollback, migration and health-check scripts | ✅ Prepared; shellcheck clean; rehearsed end to end in a systemd container against TLS-only TiDB |
| Least-privilege table grants (`deploy/aws/sql/app-grants.sql`) | ✅ Prepared; every API flow verified locally with exactly these grants |
| CI: deployment-config checks; release-artifact workflow | ✅ Prepared (`deploy-config-ci.yml`, `backend-release.yml`) |
| Region, account, instance type, domain, access model | ❌ Decision pending |
| EC2, security group, Elastic IP, IAM role, Secrets Manager, CloudWatch, SNS, DNS | ❌ Not created |
| TiDB Cloud access for EC2, new least-privilege accounts, backup verification | ❌ Not done |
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
    A -->|TLS, cert + hostname verified, port 4000| T[("TiDB Cloud<br/>advisor_group_company")]
    O[Operator] -->|SSM Session Manager<br/>no SSH| EC2
```

## 14.3 AWS resources to create

| Resource | Setting (proposed) | Decision |
|---|---|---|
| Region | Near the TiDB Cloud region; `ap-south-1` is a candidate | AWS-1 |
| EC2 | Ubuntu Server 24.04 LTS, ~2 GB RAM class (`t3.small`/`t4g.small`), gp3 20 GiB **encrypted**, IMDSv2 required | AWS-2 |
| Elastic IP | DNS target and TiDB IP access list entry | – |
| Security group `sg-fa-api` | In: 443, 80 (ACME + redirect). **No 22** (Session Manager), **never 5000**. Out: 443, 4000 to TiDB | AWS-5 |
| IAM role `fa-api-ec2` | `AmazonSSMManagedInstanceCore`, `CloudWatchAgentServerPolicy`, `GetSecretValue` on `fa-api/prod/runtime` only | AWS-11 |
| Secrets Manager | `fa-api/prod/runtime` (`DB_USER`, `DB_PASSWORD`, optional `FAST2SMS_API_KEY`); `fa-api/prod/migration` | AWS-11 |
| CloudWatch | Log groups `/fa-api/prod/app` (90 d), `nginx-access` (30 d), `nginx-error` (90 d); metric filters and alarms (`deploy/aws/cloudwatch/alarms.md`) | AWS-10 |
| SNS | `fa-api-prod-alerts` with named e-mail subscribers | AWS-10 |
| Route 53 health check | `https://<api-domain>/health` contains `"db":"ok"` | AWS-10 |
| DNS | `A <api-domain>` → Elastic IP | AWS-3 |
| Auto-recovery alarm, Budgets alert, optional DLM EBS snapshots | – | – |
| **Not needed** | RDS, load balancer, NAT gateway, ACM, S3 | – |

## 14.4 TiDB Cloud connectivity and accounts

* Access: Elastic IP in the cluster's **IP access list**, or **PrivateLink** (same region) — decision AWS-16.
* `DB_HOST` = endpoint host name exactly as on the certificate; `DB_PORT` from the console (default 4000); `DB_SSL=true`; `DB_SSL_CA` only if the console provides a cluster CA (file path).
* Accounts: an **application** account with the table-level grants in `deploy/aws/sql/app-grants.sql` (now including `SELECT` on `login_attempts` for the lockout) and a **migration** account with DDL rights, both `REQUIRE SSL`. Confirm what Render uses today; switch Render to the new application account and retire any broad credential (decision DB-1).
* `check:config -- --db` from the instance proves connectivity, TLS version and CA before the first start.

## 14.5 Why systemd instead of PM2

systemd is already part of Ubuntu (no extra npm daemon), starts at boot, loads secrets as root from a `0600` file the app user cannot read, sandboxes the process (`ProtectSystem=strict`, no capabilities, `NoNewPrivileges`, syscall filter; `systemd-analyze security` 3.6 "OK"), sends `SIGTERM` straight to Node (`ExecStart=/usr/bin/node src/server.js`), and has restart limits. PM2's cluster mode would break the in-memory rate limits anyway.

## 14.6 Deployment flow

```mermaid
flowchart TD
    A[Commit on release branch] --> B[backend-mysql-ci + secret-scan green]
    B --> C["Run backend-release with the 40-char SHA<br/>→ fa-api-SHA.tar.gz + .sha256"]
    C --> D[Copy to instance]
    D --> E["deploy-release.sh SHA tarball"]
    E -->|exit 3: new migrations| F["run-migrations.sh status / apply<br/>backup confirmed + type DB name"]
    F --> E2["deploy-release.sh SHA tarball --migrations-applied"]
    E -->|checksum, npm ci as fa-deploy,<br/>check:config --db| G[switch symlink, restart, /health]
    E2 --> G
    G -->|healthy| H[DEPLOYED]
    G -->|unhealthy| R[automatic switch back to previous release]
```

First-time order: AWS resources → TiDB access + accounts → `setup-server.sh <api-domain> <email>` (Node 22 from NodeSource, nginx, certbot with renewal test, users, unit, logs) → edit `config.env` → `render-secrets.sh` → release (moved through a private S3 bucket with a 15-minute presigned URL, checksum checked on both sides: `RELEASE_TRANSFER.md`) → migrations check → deploy → first super_admin if none → verification → CloudWatch agent (`setup-cloudwatch-agent.sh`: adds `cwagent` to `adm` so it can read the logs, restarts it, checks access) → approved Netlify cutover (page 15).

## 14.7 Verification after deployment (summary)

`/health` = `{"status":"ok","db":"ok"}`; HTTP → 301; API headers include the exact CSP, `X-Frame-Options: DENY`, HSTS; bare IP refused; port 5000 closed; `check:config` without warnings; `__Host-` cookie with `Secure; HttpOnly; SameSite=Strict`; a test enquiry from the Netlify site; once: 6th enquiry from one network gets `429`, another network gets `201`. Full table: `DEPLOYMENT_AWS.md` §10.

## 14.8 Logging and monitoring

journald → rsyslog (`fa-api` lines only, unchanged JSON) → `/var/log/fa-api/app.log` (daily, 14 kept) → CloudWatch agent. Alarms: fatal errors, unhandled errors, database unavailable, sweeper failures, rate-limit spikes, nginx 5xx, status checks, CPU/memory/disk, external `/health`. Database metrics and alerts stay in the TiDB Cloud console.

## 14.9 Open decisions (summary)

AWS-0 account · AWS-1 region · AWS-2 instance · AWS-3 domain · AWS-4 TLS (proposed nginx + Let's Encrypt) · AWS-5 access (proposed SSM only) · AWS-6 who deploys / later OIDC+SSM automation · AWS-7 RPO/RTO · AWS-9 incident roles · AWS-10 alerts/retention · AWS-11 rotation · AWS-12 staging (closed: none) · AWS-13 session revocation · AWS-16 TiDB access path · AWS-17 Render retirement · DB-1 least-privilege accounts. Full register: `DEPLOYMENT_AWS.md` §12 and page 16.
