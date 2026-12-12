# Database backup and restore (TiDB Cloud)

The production database `advisor_group_company` stays on **TiDB Cloud**. Moving to AWS changes only
where the API runs. The EC2 instance holds **no customer data**: only configuration and code.
Its EBS snapshot (optional) only speeds up rebuilding.

**Status:** nothing in this guide has been checked against the live TiDB Cloud account. The
backup features available depend on the cluster's tier (Starter/Serverless, Essential or
Dedicated). Confirm each item in the TiDB Cloud console. Targets are **decision AWS-7**.

## 1. What must be protected

| Data | Where | Contains PII |
|---|---|---|
| Enquiries, notes, SMS outbox, audit log, login attempts, admin users and sessions | TiDB Cloud | **yes** (names, mobiles, emails, messages, IP addresses) |
| Schema version | `knex_migrations` table | no |
| Configuration | `/etc/fa-api/config.env`, `deploy/aws` in Git | no |
| Secrets | AWS Secrets Manager | credentials |

Backups and exports contain customer data. Who may create, download, restore or share them,
and how long they are kept, follows the data-retention decision (**A5**). Never copy a backup
to a laptop or a ticket.

## 2. Backups

| Item | Proposal | Status |
|---|---|---|
| TiDB Cloud automatic backups | Enabled, with the longest retention the plan allows; record the retention and the backup time window | **to confirm in the console** |
| Point-in-time recovery | Enable if the tier offers it (needed for an RPO of minutes) | to confirm |
| Manual backup / snapshot before every migration and before the AWS cutover | Always; name it `pre-<git-sha>` where the console allows names | procedure |
| Independent logical export (optional, decision AWS-7) | Periodic `dumpling` export (TiDB's export tool) with the **migration** account to an encrypted, access-restricted S3 bucket in the same region, lifecycle-expired after the retention period | not set up |
| Restore drill | Before go-live, then every 3 months (proposal) | not done |
| Recovery targets | RPO (acceptable data loss) and RTO (acceptable downtime) | **decision AWS-7** |

## 3. Before a migration or the AWS cutover

1. In the TiDB Cloud console, start a manual backup (or note the latest automatic backup time
   and confirm point-in-time recovery covers "now").
2. Wait until it shows as completed. Record its name/time in the change ticket.
3. Only then answer `yes` to the backup question in `run-migrations.sh apply`.

## 4. Restore procedure (Proposed)

TiDB Cloud restores to a **new cluster** (recommended; the original stays untouched) or, on some
tiers, in place. Always prefer a new cluster.

1. **Decide the restore point** (a backup, or a point in time) with the data owner.
2. **Restore to a new cluster** in the same region. Recreate the IP access list entry (Elastic IP)
   or PrivateLink, and the two accounts if they are not part of the restore (section 4.2 of
   `DEPLOYMENT_AWS.md`).
3. **Check the restored copy** from the EC2 instance without switching the API: write a temporary
   config with the new `DB_HOST`:

   ```bash
   sudo install -m 0600 /dev/null /run/fa-api-restore.env
   sudoedit /run/fa-api-restore.env          # DB_HOST=<new-endpoint>  (and DB_PORT if different)
   sudo FA_API_EXTRA_ENV=/run/fa-api-restore.env /opt/fa-api/bin/fa-api-run npm run check:config -- --db
   sudo FA_API_EXTRA_ENV=/run/fa-api-restore.env /opt/fa-api/bin/fa-api-run npm run --silent migrate:status   # app account; expect none pending
   ```

   and compare row counts (section 5) with the expectations for the restore point.
4. **Save what would be lost:** enquiries received after the restore point are not in the copy.
   As a super_admin, export them from the **current** API before switching:
   `GET /api/v1/admin/enquiries/export?from=<restore point, ISO 8601>`. The file contains PII.
5. **Switch:** set `DB_HOST` (and `DB_SSL_CA` if the CA differs) in `/etc/fa-api/config.env`, run
   `check:config -- --db`, `systemctl restart fa-api`, `/opt/fa-api/bin/healthcheck.sh`, then the
   checks in `DEPLOYMENT_AWS.md` section 10. Admins may need to log in again.
6. **Re-enter** the exported enquiries as agreed with the business (manual; there is no import tool).
7. Keep the old cluster until the restore is confirmed, then delete it as the retention rules say.
8. Delete `/run/fa-api-restore.env` (`sudo shred -u`).

## 5. Verification queries (read-only, no PII)

Run as the application or migration account against the restored copy:

```sql
SELECT 'enquiries' t, COUNT(*) n, MAX(created_at) newest FROM enquiries
UNION ALL SELECT 'enquiry_notes', COUNT(*), MAX(created_at) FROM enquiry_notes
UNION ALL SELECT 'admin_users', COUNT(*), MAX(created_at) FROM admin_users
UNION ALL SELECT 'audit_logs', COUNT(*), MAX(created_at) FROM audit_logs
UNION ALL SELECT 'sms_notifications', COUNT(*), MAX(created_at) FROM sms_notifications;
SELECT name FROM knex_migrations ORDER BY id;   -- expect the 4 migrations of the running release
```

Table names are those created by `20261205000001_initial_schema.js`; the queries return counts
and timestamps only.

## 6. Restore drill (before go-live, then every 3 months)

1. Restore the latest backup to a **temporary** cluster.
2. Run section 4 step 3 against it (from the EC2 instance or an operator machine, with a
   temporary access-list entry; there is no staging instance, AWS-12).
3. Run section 5 and compare with production's counts at the backup time.
4. Record: start time, time until the copy was usable (this is the realistic RTO), who did it,
   and the result, in the operations log.
5. Delete the temporary cluster and any temporary access-list entries.

## 7. The EC2 instance

Rebuilding is preferred to restoring: launch a fresh Ubuntu 24.04 instance, attach the Elastic IP
and the role, run `setup-server.sh`, re-create `config.env` from `deploy/aws/env/config.env.example`
plus the recorded values, render `secrets.env`, and deploy the same release
(`DEPLOYMENT_AWS.md` section 8). An optional daily EBS snapshot (Data Lifecycle Manager, 7 days)
shortens this.
