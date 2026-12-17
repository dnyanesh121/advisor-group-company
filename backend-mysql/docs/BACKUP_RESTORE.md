# Database backup and restore (Amazon RDS for MySQL 8.4)

The production database `advisor_group_company` runs on a new **Amazon RDS for MySQL 8.4**
instance in private subnets (decision AWS-15). It starts empty and is initialised from the
migrations; the TiDB Cloud test data is not carried over. The EC2 instance holds **no customer
data**: only configuration and code. Its EBS snapshot (optional) only speeds up rebuilding.

**Status:** Proposed. No RDS instance exists yet. Retention and recovery targets are
**decision AWS-7**; instance class and Multi-AZ are **decision DB-2**.

## 1. What must be protected

| Data | Where | Contains PII |
|---|---|---|
| Enquiries, notes, SMS outbox, audit log, login attempts, admin users and sessions | Amazon RDS | **yes** (names, mobiles, emails, messages, IP addresses) |
| Schema version | `knex_migrations` table | no |
| Configuration | `/etc/fa-api/config.env`, `deploy/aws` in Git | no |
| Secrets | AWS Secrets Manager | credentials |

Backups and exports contain customer data. Who may create, download, restore or share them,
and how long they are kept, follows the data-retention decision (**A5**). Never copy a backup
to a laptop or a ticket.

## 2. Backups

| Item | Proposal | Status |
|---|---|---|
| RDS automated backups | On, retention `<days>` (1–35; proposal 14), backup window outside business hours; point-in-time restore to any second within the retention ("Latest restorable time" about 5 minutes behind) | set at creation (phase B) |
| Deletion protection; final snapshot | On; deleting the instance requires turning it off and keeps a final snapshot | set at creation |
| Encryption | Storage encrypted with KMS (`aws/rds` or a customer-managed key, DB-2); snapshots inherit it | set at creation |
| Manual snapshot before every migration and before the cutover | Always; name `pre-<git-sha>` (`pre-init-<sha>` before the first initialisation). Manual snapshots are kept until deleted (billed) | procedure |
| Copy to a second region or account (optional, decision AWS-7) | Snapshot copy or AWS Backup cross-region copy | not set up |
| Restore drill | Before go-live, then every 3 months (proposal) | not done |
| Recovery targets | RPO (acceptable data loss) and RTO (acceptable downtime) | **decision AWS-7** |

## 3. Before a migration or the cutover

1. RDS console → the instance → **Actions → Take snapshot**, name `pre-<git-sha>` (or
   `aws rds create-db-snapshot --db-instance-identifier <instance> --db-snapshot-identifier pre-<git-sha>`).
2. Wait until its status is *Available*. Record its name and time in the change ticket.
3. Only then answer `yes` to the snapshot question in `run-migrations.sh apply`.

## 4. Restore procedure (Proposed)

RDS always restores to a **new instance** (from a snapshot, or to a point in time); the original
stays untouched.

1. **Decide the restore point** (a snapshot, or a point in time) with the data owner.
2. **Restore to a new instance** with the same settings: DB subnet group `fa-db-private`,
   security group `sg-rds`, parameter group `fa-mysql84`, not publicly accessible, same
   certificate authority. Accounts and grants are part of the restored data.
3. **Check the restored copy** from the EC2 instance without switching the API: write a temporary
   config with the new `DB_HOST`:

   ```bash
   sudo install -m 0600 /dev/null /run/fa-api-restore.env
   sudoedit /run/fa-api-restore.env          # DB_HOST=<new-instance-endpoint>
   sudo FA_API_EXTRA_ENV=/run/fa-api-restore.env /opt/fa-api/bin/fa-api-run npm run check:config -- --db
   sudo FA_API_EXTRA_ENV=/run/fa-api-restore.env /opt/fa-api/bin/fa-api-run npm run --silent migrate:status   # app account; expect none pending
   ```

   and compare row counts (section 5) with the expectations for the restore point.
4. **Save what would be lost:** enquiries received after the restore point are not in the copy.
   As a super_admin, export them from the **current** API before switching:
   `GET /api/v1/admin/enquiries/export?from=<restore point, ISO 8601>`. The file contains PII.
5. **Switch:** set `DB_HOST` to the new endpoint in `/etc/fa-api/config.env` (the CA bundle
   stays the same), run `check:config -- --db`, `systemctl restart fa-api`,
   `/opt/fa-api/bin/healthcheck.sh`, then the checks in `DEPLOYMENT_AWS.md` section 10. Admins
   may need to log in again.
6. **Re-enter** the exported enquiries as agreed with the business (manual; there is no import tool).
7. Keep the old instance (deletion protection on) until the restore is confirmed, then delete
   it with a final snapshot as the retention rules say.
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

1. Restore the latest automated backup (point in time "latest restorable") to a **temporary**
   instance with the settings of section 4 step 2 (billed while it runs).
2. Run section 4 step 3 against it from the EC2 instance (no staging instance exists, AWS-12).
3. Run section 5 and compare with production's counts at that time.
4. Record: start time, time until the copy was usable (this is the realistic RTO), who did it,
   and the result, in the operations log.
5. Delete the temporary instance (skip the final snapshot) and `/run/fa-api-restore.env`.

## 7. The EC2 instance

Rebuilding is preferred to restoring: launch a fresh Ubuntu 24.04 instance, attach the Elastic IP
and the role, run `setup-server.sh`, re-create `config.env` from `deploy/aws/env/config.env.example`
plus the recorded values, render `secrets.env`, and deploy the same release
(`DEPLOYMENT_AWS.md` section 8). An optional daily EBS snapshot (Data Lifecycle Manager, 7 days)
shortens this.
