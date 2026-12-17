# TiDB production database: constraints, foreign keys and read-only checks

> **Historical (2026-12-17).** The AWS go-live uses a new Amazon RDS for MySQL 8.4 database,
> initialised from the migrations; the TiDB Cloud database held test data only and is not
> migrated (decision AWS-15). The checks below are kept as the record of the TiDB test
> database and are **not** steps of the go-live. RDS: `../DEPLOYMENT_AWS.md` section 4.

The current, temporary production database is **TiDB Cloud** (database `advisor_group_company`). Development,
tests and CI run on **MySQL 8.0**.

TiDB Cloud stays the production database; only the API moves to AWS EC2
([`../DEPLOYMENT_AWS.md`](../DEPLOYMENT_AWS.md)); there is no planned move to Amazon RDS. This page applies. The same migrations (`backend-mysql/src/db/migrations/`) build both, but TiDB applies some MySQL
syntax differently. This page records those differences and the read-only checks to run against production.

All statements on this page are **read-only** (`SELECT`, `SHOW`, `EXPLAIN`), unless a section is marked otherwise.
No setting is changed by this project; changing a cluster setting is a decision for the database owner.

TiDB facts on this page are from the official TiDB documentation (`pingcap/docs`, pages `constraints.md`,
`foreign-key.md`, `system-variables.md`, `topn-limit-push-down.md`, `mysql-compatibility.md`), read on
2026-12-07. Facts about the live database are from the read-only checks run on 2026-12-07.

## 1. Live findings (2026-12-07, read-only)

| Check | Result |
|---|---|
| `enquiries` rows | 6 |
| `enquiries.email` NULL or blank | 0 |
| `enquiries.message` NULL or blank | 0 |
| `email`, `message` nullability | Both nullable (before migration `20261207000001`) |
| `tidb_enable_check_constraint` | `OFF` |
| CHECK constraints in `SHOW CREATE TABLE enquiries` | None |
| `audit_logs` indexes | `PRIMARY`, `ix_audit_entity`, `ix_audit_admin_created` |
| Audit list `EXPLAIN` (all, and by action) | `TableFullScan` + `TopN` (a full read and sort) |

## 2. CHECK constraints

### 2.1 The four CHECK constraints in the migrations

| Table | Constraint | Rule | Defined in |
|---|---|---|---|
| `businesses` | `ck_businesses_slug` | `slug REGEXP '^[a-z0-9]+(-[a-z0-9]+)*$'` | `20261205000001_initial_schema.js` |
| `enquiries` | `ck_enquiries_mobile` | `mobile REGEXP '^[0-9]{10}$'` | `20261205000001_initial_schema.js` |
| `enquiries` | `ck_enquiries_name` | `CHAR_LENGTH(TRIM(full_name)) > 0` | `20261205000001_initial_schema.js` |
| `sms_notifications` | `ck_sms_retry_actor` | `trigger_type = 'submission' OR requested_by_admin_id IS NOT NULL` | `20261205000001_initial_schema.js` |

### 2.2 Why they are missing on TiDB

- The TiDB docs say: "The `CHECK` constraint feature is disabled by default. To enable it, you need to set the `tidb_enable_check_constraint` variable to `ON`."
- `tidb_enable_check_constraint` is **new in v7.2.0**, has scope **GLOBAL** only, **persists to the cluster**, and defaults to **`OFF`**. Before v7.2.0, TiDB has no CHECK enforcement at all.
- The tables were created while the variable was `OFF`. TiDB accepted each `CREATE TABLE` but did not keep the CHECK clauses. The live `SHOW CREATE TABLE enquiries` shows none, and `SHOW CREATE TABLE` is where TiDB lists the CHECK constraints it holds.

**Consequences on production today:**
- The four rules above are **not enforced by the database**. The API still enforces each of them, so normal use is protected. A manual insert, an import or a future code path that skips validation is not.
- **Turning the variable on later does not restore them**, because the constraints were never stored. They must be added again with `ALTER TABLE ... ADD CONSTRAINT ... CHECK (...)`.
- When a CHECK constraint is added, TiDB checks the existing rows: "If any data violates the constraint, the operation of adding the `CHECK` constraint will fail and return an error." Run the violation counts in section 4.3 first.

### 2.3 Configuration needed for enforcement (not changed by this project)

1. A TiDB version of **v7.2.0 or later** (check with `SELECT VERSION()`).
2. `SET GLOBAL tidb_enable_check_constraint = ON;`: run by the cluster owner, if the TiDB Cloud plan allows changing this variable. It affects every database on the cluster.
3. A **new, separate migration** that adds the four constraints back with `ALTER TABLE ... ADD CONSTRAINT`, after the violation counts in section 4.3 return 0. One constraint per statement.
   - Do not add a CHECK while adding a column. TiDB silently ignores a CHECK in `ALTER TABLE t ADD COLUMN a ... CHECK(...)`.
   - Do not add one through `ALTER TABLE ... CHANGE`; TiDB reports an error.
4. Confirm with `SHOW CREATE TABLE` that each constraint is listed and is not marked `NOT ENFORCED`.

Until then, **do not rely on CHECK constraints for data safety in production**. This is why migration
`20261207000001` makes `enquiries.email` and `enquiries.message` `NOT NULL`. TiDB enforces `NOT NULL` whatever this
setting is; a not-blank CHECK would have been ignored.

## 3. Foreign keys

The schema defines 16 foreign keys (listed in `DATABASE-DESIGN.md`, section 4).

**What the TiDB docs say:**
- "Starting from v6.6.0, TiDB supports foreign keys and foreign key constraints. Starting from v8.5.0, this feature becomes generally available."
- `tidb_enable_foreign_key` (GLOBAL) turns the feature on. It defaults to `ON` from v6.6.0 and `OFF` before.
- `foreign_key_checks` (SESSION and GLOBAL) turns the checks on. It defaults to `ON` from v6.6.0 and `OFF` before.
- "If you upgrade a TiDB cluster created before v6.6.0 to v6.6.0 or later, the foreign keys created before the upgrade are still ineffective." Such a key shows the comment `/* FOREIGN KEY INVALID */` in `SHOW CREATE TABLE`. It has to be dropped and created again to be enforced.
- Foreign keys are not supported on partitioned tables, on `BLOB`/`TEXT` columns or on virtual generated columns. None of the 16 keys uses any of these.
- With `foreign_key_checks` off, no checks and no reference actions (`CASCADE`, `SET NULL`) are executed.

**This application's compatibility:**
- The application and migrations never turn `foreign_key_checks` off. Only the test-database reset (`tests/integration/resetDb.js`) does, and only on a database whose name ends in `_test`.
- So the application relies on the **server default**. On TiDB v6.6.0 or later that default is `ON`.
- The delete rules in `DATABASE-DESIGN.md`, especially `CASCADE` on sessions, access grants and role permissions, and `SET NULL` on audit rows, only take effect when **all three** hold:
  - `tidb_enable_foreign_key = ON`;
  - `foreign_key_checks = ON`;
  - the key is not marked invalid.
- If any of those is false, deactivating rather than deleting (the application's normal practice) still keeps the data consistent. A manual `DELETE` would not be protected.

**Status:** not yet verified on production. Run section 4.4.

## 4. Read-only verification checklist

Run these with a read-only account. They return counts and metadata only, never customer data.

### 4.1 Connection and versions

```sql
SELECT DATABASE() AS db_name, VERSION() AS version;   -- expect advisor_group_company; TiDB version in the string
SHOW VARIABLES LIKE 'tidb_enable_check_constraint';    -- currently OFF
SHOW VARIABLES LIKE 'tidb_enable_foreign_key';
SHOW VARIABLES LIKE 'foreign_key_checks';              -- this session; GLOBAL value below
SHOW GLOBAL VARIABLES LIKE 'foreign_key_checks';
SELECT name, batch FROM knex_migrations ORDER BY id;   -- applied migrations
```

### 4.2 Before applying migration `20261207000001`

```sql
SELECT COUNT(*) AS total_rows,
       SUM(email IS NULL)   AS email_null,     -- must be 0, or the migration refuses to run
       SUM(message IS NULL) AS message_null,   -- must be 0, or the migration refuses to run
       SUM(email IS NOT NULL AND TRIM(email) = '')     AS email_blank,    -- allowed by NOT NULL; report only
       SUM(message IS NOT NULL AND TRIM(message) = '') AS message_blank   -- allowed by NOT NULL; report only
FROM enquiries;
SHOW INDEX FROM audit_logs;   -- expect PRIMARY, ix_audit_entity, ix_audit_admin_created only
```

### 4.3 CHECK rules: violation counts (all must be 0 before the constraints are added again)

```sql
SELECT COUNT(*) AS bad_slug   FROM businesses        WHERE NOT (slug REGEXP '^[a-z0-9]+(-[a-z0-9]+)*$');
SELECT COUNT(*) AS bad_mobile FROM enquiries         WHERE NOT (mobile REGEXP '^[0-9]{10}$');
SELECT COUNT(*) AS bad_name   FROM enquiries         WHERE CHAR_LENGTH(TRIM(full_name)) = 0;
SELECT COUNT(*) AS bad_retry  FROM sms_notifications WHERE trigger_type <> 'submission' AND requested_by_admin_id IS NULL;
SHOW CREATE TABLE businesses;          -- CHECK constraints present?
SHOW CREATE TABLE enquiries;
SHOW CREATE TABLE sms_notifications;
```

### 4.4 Foreign keys: present, effective, no orphans

```sql
SELECT TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME, DELETE_RULE
FROM information_schema.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE() ORDER BY TABLE_NAME, CONSTRAINT_NAME;   -- expect 16 rows
```

In the output of each statement below, look for `/* FOREIGN KEY INVALID */`. It must not appear.

```sql
SHOW CREATE TABLE admin_users;  SHOW CREATE TABLE role_permissions;  SHOW CREATE TABLE admin_business_access;
SHOW CREATE TABLE enquiries;    SHOW CREATE TABLE enquiry_notes;     SHOW CREATE TABLE sms_notifications;
SHOW CREATE TABLE admin_sessions; SHOW CREATE TABLE audit_logs;
```

Orphan counts: every value must be 0.

```sql
SELECT
 (SELECT COUNT(*) FROM admin_users c LEFT JOIN roles p ON p.id = c.role_id WHERE p.id IS NULL)                                          AS admin_role,
 (SELECT COUNT(*) FROM admin_users c LEFT JOIN admin_users p ON p.id = c.created_by WHERE c.created_by IS NOT NULL AND p.id IS NULL)     AS admin_created_by,
 (SELECT COUNT(*) FROM role_permissions c LEFT JOIN roles p ON p.id = c.role_id WHERE p.id IS NULL)                                     AS rp_role,
 (SELECT COUNT(*) FROM role_permissions c LEFT JOIN permissions p ON p.id = c.permission_id WHERE p.id IS NULL)                         AS rp_permission,
 (SELECT COUNT(*) FROM admin_business_access c LEFT JOIN admin_users p ON p.id = c.admin_id WHERE p.id IS NULL)                         AS aba_admin,
 (SELECT COUNT(*) FROM admin_business_access c LEFT JOIN businesses p ON p.id = c.business_id WHERE p.id IS NULL)                       AS aba_business,
 (SELECT COUNT(*) FROM admin_business_access c LEFT JOIN admin_users p ON p.id = c.granted_by WHERE c.granted_by IS NOT NULL AND p.id IS NULL) AS aba_granted_by,
 (SELECT COUNT(*) FROM enquiries c LEFT JOIN businesses p ON p.id = c.business_id WHERE c.business_id IS NOT NULL AND p.id IS NULL)     AS enq_business,
 (SELECT COUNT(*) FROM enquiries c LEFT JOIN enquiry_statuses p ON p.id = c.status_id WHERE p.id IS NULL)                               AS enq_status,
 (SELECT COUNT(*) FROM enquiries c LEFT JOIN admin_users p ON p.id = c.assigned_admin_id WHERE c.assigned_admin_id IS NOT NULL AND p.id IS NULL) AS enq_assignee,
 (SELECT COUNT(*) FROM enquiry_notes c LEFT JOIN enquiries p ON p.id = c.enquiry_id WHERE p.id IS NULL)                                 AS note_enquiry,
 (SELECT COUNT(*) FROM enquiry_notes c LEFT JOIN admin_users p ON p.id = c.admin_id WHERE p.id IS NULL)                                 AS note_admin,
 (SELECT COUNT(*) FROM sms_notifications c LEFT JOIN enquiries p ON p.id = c.enquiry_id WHERE p.id IS NULL)                             AS sms_enquiry,
 (SELECT COUNT(*) FROM sms_notifications c LEFT JOIN admin_users p ON p.id = c.requested_by_admin_id WHERE c.requested_by_admin_id IS NOT NULL AND p.id IS NULL) AS sms_requested_by,
 (SELECT COUNT(*) FROM admin_sessions c LEFT JOIN admin_users p ON p.id = c.admin_id WHERE p.id IS NULL)                                AS session_admin,
 (SELECT COUNT(*) FROM audit_logs c LEFT JOIN admin_users p ON p.id = c.admin_id WHERE c.admin_id IS NOT NULL AND p.id IS NULL)         AS audit_admin;
```

### 4.5 After applying migration `20261207000001`

```sql
SELECT name, batch FROM knex_migrations ORDER BY id;   -- 20261207000001_... present, in its own batch
SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'enquiries' AND COLUMN_NAME IN ('email', 'message');
-- expect varchar(254) NO, text NO
SELECT COUNT(*) FROM enquiries;   -- unchanged (6 on 2026-12-07, plus any new enquiries)
SHOW INDEX FROM audit_logs;       -- adds ix_audit_created (created_at, id) and ix_audit_action_created (action, created_at, id)

EXPLAIN SELECT a.id, a.action, a.entity_type, a.entity_id, a.changes, a.request_id, a.created_at,
               u.public_id, u.full_name
FROM audit_logs a LEFT JOIN admin_users u ON u.id = a.admin_id
ORDER BY a.created_at DESC, a.id DESC LIMIT 50 OFFSET 0;

EXPLAIN SELECT a.id, a.action, a.entity_type, a.entity_id, a.changes, a.request_id, a.created_at,
               u.public_id, u.full_name
FROM audit_logs a LEFT JOIN admin_users u ON u.id = a.admin_id
WHERE a.action = 'auth.login'
ORDER BY a.created_at DESC, a.id DESC LIMIT 50 OFFSET 0;
```

**Expected TiDB plans:**
- TiDB pushes the `TopN` (`ORDER BY ... LIMIT`) below the `LEFT JOIN` to `audit_logs`, because the sort uses only columns of the outer table (TiDB docs, "TopN can be pushed down into Join").
- With the new indexes, the audit side should read `IndexFullScan` on `ix_audit_created` (first query) or `IndexRangeScan` on `ix_audit_action_created` (second query), with `keep order:true, desc` and a `Limit` in place of the full sort.
- **Shape seen on TiDB v8.5.1 (section 6):**

    ```
    Sort (≤ 50 rows)
    └─HashJoin (left outer join)
      ├─TableFullScan table:u (admin_users)
      └─IndexLookUp (limit embedded count:50)
        ├─Limit count:50
        │ └─IndexFullScan table:a, index:ix_audit_created(created_at, id) keep order:true, desc
        └─TableRowIDScan
    ```

  The `TableFullScan` on `admin_users` and the final `Sort` are expected and cheap: there are only a few admins, and the sort covers at most one page. A **`TableFullScan` on `table:a` (`audit_logs`) with a `TopN`** means the index is not being used.
- **With very few audit rows, TiDB may still choose a full scan; that is correct and cheap at that size.**
- **Note the plan, the audit row count and the date in this file.**

## 5. Applying the migration to production (for the operator; not done by this project)

Read section 6 first: the migration has passed on a disposable TiDB v8.5.1 database. Confirm the production TiDB version with section 4.1.

1. Take a backup or confirm the TiDB Cloud point-in-time recovery window.
2. Run sections 4.1 and 4.2. If `email_null` or `message_null` is not 0, stop: the migration would refuse anyway, and the data owner must decide how to complete those records.
3. With the production environment variables in place, run the migration command:

    ```bash
    NODE_ENV=production npm run migrate
    ```

   The migration then runs in its own batch.
4. Run section 4.5.

**Rollback, if ever needed:**
- `npm run migrate:rollback -- --confirm-production-rollback=advisor_group_company` rolls back only the newest batch: this migration.
- It makes both columns nullable again and drops the two indexes. No row is changed.
- The guard refuses any batch that contains the initial schema.

**Notes:**
- The migration changes one thing per `ALTER TABLE` statement and skips steps that are already done. A run that stops part-way through (DDL cannot be rolled back as a transaction) can simply be run again.
- `NOT NULL` is added only after the migration has counted the rows that hold NULL and found none.
- This migration has passed on MySQL 8.0 and on disposable TiDB v8.5.1 (section 6) and v8.5.3 (2026-12-12, including rollback and re-apply). It has not run on the production cluster, so do steps 1 and 2 first.
- On the AWS server use `deploy/aws/scripts/run-migrations.sh apply` (it asks for the backup confirmation and the database name) instead of step 3; see `GO_LIVE_PRODUCTION.md` section 7.
- The code already live on Render requires `email` and `message`, so it keeps working after this migration.
- Adding the indexes is an online operation on TiDB; the table stays readable and writable.

## 6. TiDB compatibility test (2026-12-09)

All migrations were run from scratch on a **disposable local TiDB server** and checked in detail. No connection was made to the production cluster or to `advisor_group_company`.

| | |
|---|---|
| Server | Official image `pingcap/tidb:v8.5.1` (Community), standalone (`unistore` storage), bound to 127.0.0.1 in the build container |
| Database | `advisor_group_company_migration_test`, created empty for the test; a dedicated test user; the production database name does not exist on this server |
| Settings | `tidb_enable_check_constraint=OFF`, `tidb_enable_foreign_key=ON`, `foreign_key_checks=ON`. The CHECK value matches production; the foreign-key settings are the v6.6+ defaults. |
| Runner | The project's own commands: `npm run migrate`, `knex migrate:down`, `knex migrate:rollback --all`, `npm run migrate:rollback` (guarded script) |
| Reference | The local MySQL 8.0.46 test database built by the same 4 migrations |
| Not covered | TiKV/TiFlash storage and TiDB Cloud specifics. The production TiDB version has not been confirmed (section 4.1). |

### 6.1 Results

**Final run (after the T1 fix, 2026-12-09): 43 of 44 checks passed.**
- The one remaining "failure" is the strict column-by-column comparison with MySQL. It flags only the metadata differences T3 and T4: 10 `DEFAULT_GENERATED` labels and the collation of one Knex bookkeeping column.
- There are 0 other differences. Indexes and foreign keys are identical.

The first run, before the fix, scored 42 of 44; the second failure was T1.

| Area | Result |
|---|---|
| Migrations from scratch | **PASS.** All 4 applied in one batch, exit code 0. |
| Application schema | **PASS.** All 13 application tables have the same columns, types, nullability, defaults and collations as MySQL. All indexes match MySQL by name, uniqueness and column order. All 16 foreign keys match MySQL by columns and delete/update rules. |
| R1 | **PASS.** `email` is `varchar(254) NOT NULL` and `message` is `text NOT NULL`, both `utf8mb4_0900_ai_ci`. NULL values are rejected (`ER_BAD_NULL_ERROR`), and so is an omitted column (`ER_NO_DEFAULT_FOR_FIELD`). |
| R2 | **PASS.** `ix_audit_created (created_at, id)` and `ix_audit_action_created (action, created_at, id)` exist. |
| Foreign keys enforced | **PASS.** None is marked `FOREIGN KEY INVALID`. Unknown parent rejected, `CASCADE` (sessions), `SET NULL` (audit admin) and `RESTRICT` (business with enquiries) all work. |
| CHECK constraints | Absent, as on production: an invalid mobile number is accepted by the database. The API still rejects it. |
| `EXPLAIN` (30,000 audit rows; 2 and 10 admins) | **PASS.** Both list queries read their new index in order with `LIMIT 50` pushed into the index read (shape in section 4.5). Without the indexes, both read the whole audit table (`TableFullScan` + `TopN`). Unlike MySQL, TiDB uses the index even with only 2 admins. |
| Application query | **PASS.** `listAudit` returns the right totals and newest-first order, with ties broken by id. |
| Rollback and re-apply of `20261207000001` | **PASS.** `down()` makes both columns nullable and drops only the two indexes. Re-apply restores them. Every enquiry and audit row is identical throughout, including Unicode text and blank values. |
| NULL guard | **PASS.** The migration refuses while NULL rows exist and changes nothing: columns stay nullable, no index is added, data is identical and the migration is not recorded. |
| Interrupted run | **PASS.** With one column and one index already changed by hand, a re-run completes the rest. |
| Guarded rollback script | **PASS.** `npm run migrate:rollback` rolls back the new migration's batch only; `npm run migrate` re-applies it. |
| Full rollback of all migrations | **PASS after the T1 fix.** `knex migrate:rollback --all` runs every `down()` on TiDB and leaves 0 application tables; a fresh `migrate:latest` rebuilds an identical schema (13 tables, 4 migrations, 6 businesses). Before the fix this failed in `20261206000001` (section 6.2). |

### 6.2 MySQL and TiDB differences found

| # | Difference | Impact | Action |
|---|---|---|---|
| T1 | **`20261206000001_drop_legacy_mongo_id.js` `down()` fails on TiDB.** Its single statement `ALTER TABLE enquiries ADD COLUMN legacy_mongo_id ..., ADD UNIQUE KEY uk_enquiries_legacy_mongo_id (legacy_mongo_id)` returns "column does not exist: legacy_mongo_id". TiDB cannot add a column and an index on that new column in one `ALTER TABLE`. The statement fails as a whole; nothing is half-applied. | Only matters when that migration is rolled back. On production the guarded rollback refuses any batch that also holds the initial schema. If `20261206000001` is in its own batch on production (check `knex_migrations`), a confirmed rollback of it would fail safely. Development rollbacks against TiDB fail. | **Fixed (2026-12-09):** `down()` now runs two statements: `ADD COLUMN legacy_mongo_id CHAR(24) NULL AFTER message`, then `ADD UNIQUE KEY uk_enquiries_legacy_mongo_id (legacy_mongo_id)`. `up()` is unchanged.<br>**Verified on TiDB v8.5.1:**<ul><li>down of the last two migrations restores the column and its unique key;</li><li>up removes them again;</li><li>`rollback --all` then leaves 0 application tables;</li><li>a fresh `latest` gives 4 migrations and 13 tables.</li></ul>**Verified on MySQL 8.0.46:** `npm run test:ci`, 449/449 passed, 100% coverage. |
| T2 | CHECK constraints are not kept while `tidb_enable_check_constraint=OFF` (section 2). | The database does not enforce the 4 rules; the API does. | Documented; enabling them is the cluster owner's decision. |
| T3 | Timestamp columns with `DEFAULT CURRENT_TIMESTAMP(3)`: MySQL reports `EXTRA = DEFAULT_GENERATED`, TiDB reports nothing. | None: the default value is identical. Metadata only. | None. |
| T4 | Knex's own tables (`knex_migrations`, `knex_migrations_lock`) use collation `utf8mb4_bin` on TiDB and `utf8mb4_0900_ai_ci` on MySQL. Knex creates them without a collation, so they take the server default (`default_collation_for_utf8mb4`). | None: they hold only migration file names. | None. |
| T5 | Query plans: TiDB pushes `ORDER BY ... LIMIT` below the `LEFT JOIN`, so the new indexes are used even with very few admins. MySQL 8 needs about 10 admins or more (see `DATABASE-DESIGN.md`, "R2 index design"). | Production (TiDB) gets the full benefit of R2. | None for production; R9 is for MySQL only. |
