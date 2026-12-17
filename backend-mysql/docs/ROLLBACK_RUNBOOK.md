# Rollback runbook

For the API on AWS EC2 (`deploy/aws`), the Amazon RDS for MySQL 8.4 database and the Netlify frontend. Run
commands in a Session Manager shell on the instance. Paths `deploy/aws/scripts/…` refer to the
copy of the repository used for deployments (for example `~/fa`).

**Golden rules**

1. Roll back **code** freely; never roll back a **database migration** in production
   (fix forward or restore, section 4).
2. Check `/health` and the journal after every step.
3. Write down what you did and when (times in UTC): it is the incident record.

## 0. Decide quickly

| Symptom after a change | Go to |
|---|---|
| The deploy script printed `ROLLED BACK to …` | Already rolled back automatically. Verify (section 5), then investigate the failed release. |
| New release is live but misbehaving (errors, wrong behaviour), no new migrations | 1 |
| New release added migrations and is misbehaving | 1, after reading 1.2 |
| A configuration or secret change broke the API | 2 |
| nginx or certificate change broke HTTPS | 3 |
| Data damaged or lost | 4 |
| The whole AWS API is down after the cutover and cannot be fixed quickly | 6 (point the frontend back at Render) |

## 1. Code rollback

### 1.1 To the previous release

```bash
sudo deploy/aws/scripts/rollback-release.sh
```

It switches `/opt/fa-api/current` to the release recorded in `/opt/fa-api/previous-release`,
clears a systemd start-limit lock if the bad release crash-looped, restarts the service and runs
the health check (exit 0 = `ACTIVE: <sha>`). Verified in a local rehearsal.

### 1.2 To a specific installed release

```bash
ls -1t /opt/fa-api/releases/              # installed releases, newest first
sudo deploy/aws/scripts/rollback-release.sh <git-sha>
```

If the active release has migrations the target does not know, the script lists them and asks
you to type `ROLLBACK`. Continue **only** if those migrations are backwards compatible
(additive: new tables or nullable columns). If they are not, do not roll back the code: fix
forward with a new release, or restore the database (section 4).

### 1.3 Release no longer installed

Download the release artifact again (GitHub Actions → backend-release run for that SHA; artifacts
are kept 30 days, otherwise run the workflow again for the same SHA) and move it to the instance
as in [`RELEASE_TRANSFER.md`](RELEASE_TRANSFER.md), then
`sudo deploy/aws/scripts/deploy-release.sh <sha> fa-api-<sha>.tar.gz`.

## 2. Configuration or secret rollback

```bash
sudo cp -a /etc/fa-api/config.env /etc/fa-api/config.env.bak-$(date -u +%Y%m%dT%H%M%SZ)   # before any change
# to roll back:
sudo cp -a /etc/fa-api/config.env.bak-<timestamp> /etc/fa-api/config.env
sudo /opt/fa-api/bin/fa-api-run npm run check:config -- --db
sudo systemctl restart fa-api && sudo /opt/fa-api/bin/healthcheck.sh
```

Secrets: re-render from Secrets Manager (`render-secrets.sh fa-api/prod/runtime`). Secrets
Manager keeps the previous version as `AWSPREVIOUS`; if the database password was changed, the
old password no longer works in RDS, so restore the **database** side first or set the new one
correctly. Never paste a password into a terminal command line.

If the service refuses to start after several failures: fix the cause, then
`sudo systemctl reset-failed fa-api && sudo systemctl start fa-api`.

## 3. nginx and certificate rollback

```bash
sudo nginx -t                                   # always before reload
# back to the configuration from the repository (fill in the real domain):
sed 's/<api-domain>/<your-api-domain>/g' deploy/aws/nginx/fa-api.conf | sudo tee /etc/nginx/sites-available/fa-api >/dev/null
sudo nginx -t && sudo systemctl reload nginx
```

A failed reload keeps the old configuration running. Certificates: `sudo certbot certificates`;
renewal problems: `sudo certbot renew --dry-run` and the Let's Encrypt e-mails.

## 4. Database problems (Amazon RDS)

| Situation | Action |
|---|---|
| The first initialisation of the fresh database failed | No traffic yet: restore the `pre-init-<sha>` snapshot to a new instance (or, as the RDS master, drop and recreate the empty database and run `db-users.sql` again), fix the cause, run `run-migrations.sh apply` again. |
| A later migration failed part-way | DDL is not transactional. Do **not** re-run blindly. `run-migrations.sh status`, inspect the schema, fix forward with a corrected migration, or restore the pre-migration snapshot (`BACKUP_RESTORE.md` section 4). |
| A migration succeeded but the release is bad and the old code is incompatible | Fix forward (preferred), or restore the pre-migration backup, which loses later changes: export them first (`BACKUP_RESTORE.md` section 4 step 4). |
| Data deleted or corrupted | Stop the damage (for example `systemctl stop fa-api` if the API causes it; the public site then shows the call-us message), then point-in-time restore to a new instance (`BACKUP_RESTORE.md` section 4). |
| RDS unavailable (failover, maintenance, storage full) | `/health` shows `"db":"unavailable"`. Check RDS events and the `FreeStorageSpace` alarm; a Multi-AZ failover recovers by itself in about a minute; storage autoscaling or a manual storage increase fixes a full disk. No API action unless the endpoint changed. |
| `npm run migrate:rollback -- --confirm-production-rollback=advisor_group_company` | Last resort, for a non-initial batch only, after a fresh backup, decided by the data owner. It refuses batches containing the initial schema. |

## 5. Verify after any rollback

```bash
systemctl is-active fa-api
readlink -e /opt/fa-api/current
curl -s https://<api-domain>/health          # {"status":"ok","db":"ok"}
journalctl -u fa-api -n 50 --no-pager        # "server started", no "fatal"
```

Then the read-only verifier (any machine):
`deploy/aws/scripts/verify-production.sh --api https://<api-domain> --frontend https://advisor-group-company.netlify.app`
(all checks must pass), one test enquiry from the website (mark it as a test) and the checks in
`DEPLOYMENT_AWS.md` section 10.

## 6. Frontend: point back at Render (only during the cutover window)

Possible only while the Render service still runs (decision AWS-17). Render uses the TiDB
**test** database, **not** RDS: enquiries already received by AWS stay in RDS (nothing is
lost), but enquiries sent to Render after this rollback land in TiDB. The data owner exports
them (read-only) and re-enters them in RDS before the next cutover attempt.

1. Netlify → Site configuration → Environment variables: set `VITE_API_URL` back to
   `https://advisor-group-mysql-api.onrender.com`.
2. Trigger a new deploy (clear cache). The build writes the matching `connect-src` into
   `_headers`.
3. Or, faster: Netlify → Deploys → the last deploy before the cutover → **Publish deploy**
   (instant rollback to that build).
4. Check the live site: submit a test enquiry; the browser's network tab shows the Render URL.
5. `verify-production.sh --api https://advisor-group-mysql-api.onrender.com --frontend https://advisor-group-company.netlify.app`
   must pass (CSP and bundle name the Render URL again).

After Render is retired this path no longer exists: fix forward on AWS (sections 1–4).

## 6a. Website on S3 + CloudFront

Only after the website has moved (`deploy/aws/frontend/README.md`).

1. Actions → `frontend-deploy` → run it for the last good commit (reviewer approval). It
   rebuilds that commit, uploads it, invalidates `/*` and runs the smoke checks.
2. If the workflow cannot run: with the `fa-website-deploy` role, restore the previous versions
   of `index.html` and the other non-asset files from S3 versioning, then
   `aws cloudfront create-invalidation --distribution-id <id> --paths '/*'`.
3. If the response headers policy was changed (CSP), put the previous policy back first. Every
   run of the workflow keeps its policy as an artifact.
4. Until FE-3 (Netlify retired): point the site's DNS back at Netlify. That site was left
   unchanged.
5. `verify-production.sh --api https://<api-domain> --origin https://<site-domain> --frontend https://<site-domain>`
   must pass.

## 7. Who decides

The person deploying may run sections 1–3 and 5 at any time. Section 4 restores and section 6
need the approval named in decision AWS-9 (incident roles), except when production is fully
down and no approver can be reached within the agreed time.
