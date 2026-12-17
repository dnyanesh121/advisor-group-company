# deploy/aws — EC2 configuration for the backend API

Files to run `backend-mysql` on one Ubuntu 24.04 EC2 instance behind nginx (Let's Encrypt), as a
systemd service, against a new Amazon RDS for MySQL 8.4 database in private subnets. The full guide, with reasons and
decisions, is [`backend-mysql/docs/DEPLOYMENT_AWS.md`](../../backend-mysql/docs/DEPLOYMENT_AWS.md).

**Nothing here creates AWS resources or touches production.** The scripts run on the instance,
as root, and print no secret values.

| Path | Installed as | Purpose |
|---|---|---|
| `nginx/fa-api.conf` | `/etc/nginx/sites-available/fa-api` (`<api-domain>` replaced) | HTTPS reverse proxy to `127.0.0.1:5000`, `X-Forwarded-For $remote_addr`, 64 kB body limit, TLS 1.2/1.3 |
| `nginx/00-default-deny.conf` | `/etc/nginx/sites-available/00-default-deny` | refuses requests for unknown host names |
| `systemd/fa-api.service` | `/etc/systemd/system/fa-api.service` | hardened unit running `node src/server.js` as `fa-api` |
| `env/config.env.example` | `/etc/fa-api/config.env` (0644) | non-secret settings |
| `env/secrets.env.example` | `/etc/fa-api/secrets.env` (0600) | template only; render with `render-secrets.sh` |
| `env/migration.env.example` | never installed | documents the migration secret's keys |
| `logrotate/30-fa-api-rsyslog.conf` | `/etc/rsyslog.d/30-fa-api.conf` | journal → `/var/log/fa-api/app.log` |
| `logrotate/fa-api` | `/etc/logrotate.d/fa-api` | daily rotation, 14 kept |
| `sql/db-users.sql` | run once as the RDS master, before the migrations | database, application and migration accounts (`REQUIRE SSL`), migration grants |
| `sql/app-grants.sql` | run once as the RDS master, after the migrations | least-privilege table grants for the application account |
| `rds/global-bundle.pem` (+ `.sha256`) | `/opt/fa-api/ca/rds-ca-bundle.pem` (0644) by `setup-server.sh` after the checksum check | Amazon RDS CA bundle for `DB_SSL_CA` |
| `cloudwatch/amazon-cloudwatch-agent.json` | CloudWatch agent config | logs and memory/disk metrics |
| `cloudwatch/alarms.md` | – | metric filters and alarms to create |
| `ssh/99-fa-hardening.conf` | `/etc/ssh/sshd_config.d/` | only if SSH is used at all (Session Manager recommended) |
| `scripts/setup-server.sh` | – | one-time bootstrap (packages, Node 22, users, RDS CA bundle, unit, logs, nginx, certificate) |
| `scripts/update-rds-ca-bundle.sh` | never installed | `--check` the committed RDS CA bundle (CI); `--fetch` a new copy for review in a pull request |
| `scripts/render-secrets.sh` | – | Secrets Manager → `/etc/fa-api/secrets.env` |
| `scripts/deploy-release.sh` | – | install, pre-flight, switch, health check, automatic rollback |
| `scripts/rollback-release.sh` | – | switch back to the previous or a named release |
| `scripts/run-migrations.sh` | – | migration status/apply with the migration account (RDS snapshot confirmation required; typed `initialise` on a fresh database) |
| `scripts/fa-api-run` | `/opt/fa-api/bin/fa-api-run` | run one command as `fa-api` with the service's environment |
| `scripts/healthcheck.sh` | `/opt/fa-api/bin/healthcheck.sh` | waits for `{"status":"ok","db":"ok"}` |
| `scripts/setup-cloudwatch-agent.sh` | – | installs the signature-checked CloudWatch agent, adds `cwagent` to `adm`, loads the config, restarts, checks log access (`--check` only checks) |
| `s3/*.json` | – | release-transfer bucket policy, lifecycle and operator policy (`backend-mysql/docs/RELEASE_TRANSFER.md`) |
| `tests/cloudwatch-agent-access.sh` | never installed | Docker test of `setup-cloudwatch-agent.sh` on Ubuntu 24.04 with systemd (CI: `deploy-config-ci`) |
| `frontend/` | – | website on S3 + CloudFront: routing function, response headers policy (generated), OAC, distribution, bucket policy and lifecycle ([`frontend/README.md`](frontend/README.md)) |
| `iam/*.json` | – | GitHub OIDC trust and permissions of the website deploy role; trust and policy of the EC2 instance role |
| `scripts/deploy-frontend.sh` | – | publishes `frontend/dist` to S3 in a safe order, invalidates CloudFront, smoke checks (`frontend-deploy` workflow) |
| `tests/deploy-frontend.sh` | never installed | tests `deploy-frontend.sh` with a stubbed AWS CLI and a simulated CloudFront site (CI: `frontend-ci`) |
| `scripts/verify-production.sh` | `/opt/fa-api/bin/verify-production.sh` | read-only external checks (health, headers, CORS, admin 401, HTTP→HTTPS, default-deny, website CSP and bundle); see `backend-mysql/docs/GO_LIVE_PRODUCTION.md` |

## Order of use

1. AWS resources exist, including RDS (guide sections 2–4); `sql/db-users.sql` run as the RDS
   master; both passwords in Secrets Manager.
2. `sudo deploy/aws/scripts/setup-server.sh <api-domain> <ops-email>`
3. Edit `/etc/fa-api/config.env`; `sudo deploy/aws/scripts/render-secrets.sh fa-api/prod/runtime`
4. Move a `backend-release` artifact (tarball + `.sha256`) to the instance through the private
   S3 bucket and check both checksums (`backend-mysql/docs/RELEASE_TRANSFER.md`).
5. `sudo deploy/aws/scripts/deploy-release.sh <sha> fa-api-<sha>.tar.gz` → exit 3 on the first
   run (migration check); `sudo deploy/aws/scripts/run-migrations.sh status /opt/fa-api/releases/<sha>`;
   on the fresh database `run-migrations.sh apply` (after a manual RDS snapshot), then
   `sql/app-grants.sql` as the RDS master; then re-run step 5 with `--migrations-applied`, and
   create the first super_admin (`sudo /opt/fa-api/bin/fa-api-run npm run admin:create`).
6. Verify (guide section 10); `sudo deploy/aws/scripts/setup-cloudwatch-agent.sh` (all `PASS`);
   create the alarms; remove the release files (`RELEASE_TRANSFER.md` step 7).

Exit codes of `deploy-release.sh`: `0` deployed; `1` failed (nothing switched, or switched back
automatically); `2` usage or precondition; `3` installed but not switched, because migrations
must be confirmed first.

## Validation

* `tests/unit/deployConfig.test.js` (backend Jest) checks these files against the application:
  the env templates satisfy the production schema, nginx and `TRUST_PROXY` agree, the unit's
  stop timeout exceeds the app's shutdown timeout, the scripts are strict-mode bash, and the
  fixes from the rehearsal stay in place.
* `.github/workflows/deploy-config-ci.yml`: shellcheck, the RDS CA bundle check, `nginx -t` in
  Ubuntu 24.04, `systemd-analyze verify`.
* Rehearsed end to end (2026-12-12) in a local Ubuntu 24.04 systemd container: first deploy with
  migration gate, routine deploy, broken release rolled back automatically, manual rollbacks,
  checksum refusal, wrong-CA refusal, graceful stop.
* Fresh-database rehearsal (2026-12-17) against MySQL 8.4.13 with TLS required: `db-users.sql`,
  `app-grants.sql` refused before and applied after the migrations, `run-migrations.sh`
  (status, refusals, `initialise`, idempotent re-run), `check:config --db` with certificate-name
  verification, `admin:create`, `/health` and an admin login. Not yet run on AWS.
