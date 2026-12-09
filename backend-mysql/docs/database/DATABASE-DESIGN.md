# Advisor Group – Database Design (MySQL 8 and TiDB)

Design audit of the database behind the enquiry API (`backend-mysql/`). The current, temporary production
database is **TiDB Cloud**; development, tests and CI run on **MySQL 8.0**. Both are built by the same migrations.

The intended future production database is **Amazon RDS for MySQL 8.4**, with the API on AWS EC2
([`../DEPLOYMENT_AWS.md`](../DEPLOYMENT_AWS.md)). Moving there needs a separately tested and approved data and
schema migration (`DEPLOYMENT_AWS.md`, section 7.8); it has not happened.

| | |
|---|---|
| Scope | All 15 tables: 13 application tables and 2 Knex migration tables |
| Source of truth | `backend-mysql/src/db/migrations/` (4 migrations, including `20261207000001` for R1 and R2) |
| Verified against | A MySQL 8.0.46 test schema built by those migrations (`information_schema`, read-only), plus read-only checks on the production TiDB database `advisor_group_company` (2026-12-07; see [`TIDB-PRODUCTION.md`](TIDB-PRODUCTION.md)) |
| Engine / charset | InnoDB, `utf8mb4`, collation `utf8mb4_0900_ai_ci`, `DATETIME(3)` in UTC |
| Audit date | 2026-12-07 |
| Overall verdict | **Suitable for production.** 1NF and 2NF pass; 3NF passes, with one deliberate exception in `audit_logs`. R1 and R2 are implemented by migration `20261207000001`, which is not yet applied to production. On TiDB the CHECK constraints are not enforced (section 4). |

### MySQL test schema and TiDB production schema

The migrations are identical for both, but the resulting schemas are not. Unless a row below says otherwise,
everything in this document applies to both.

| Aspect | MySQL 8.0 (development, tests, CI) | TiDB Cloud (current, temporary production), as checked on 2026-12-07 |
|---|---|---|
| Tables, columns, keys, indexes | As in sections 2–5 | Same, verified for `enquiries` and `audit_logs` |
| CHECK constraints (4) | Present and enforced | **Absent.** `tidb_enable_check_constraint = OFF`, so TiDB did not keep them. The API still enforces each rule. |
| `NOT NULL` | Enforced | Enforced (independent of the CHECK setting) |
| `enquiries.email`, `message` | `NOT NULL` once `20261207000001` has run (tests run it) | Nullable until `20261207000001` is applied. 6 rows, none NULL or blank. |
| `audit_logs` list indexes | `ix_audit_created`, `ix_audit_action_created` (from `20261207000001`) | Not yet present; both list queries use `TableFullScan` + `TopN` |
| Foreign keys (16) | Enforced (InnoDB) | Enforced only on TiDB v6.6.0 or later, with `tidb_enable_foreign_key` and `foreign_key_checks` on and no key marked `FOREIGN KEY INVALID`. **Not yet verified.** |
| Descending indexes | Supported | Not supported; this schema uses none |
| Query plans | MySQL optimizer (section 5) | TiDB optimizer: `TopN` is pushed below the `LEFT JOIN` to `audit_logs` |
| Migrations | All 4 run and roll back | Tested on a disposable TiDB v8.5.1 database (2026-12-09): all 4 run from scratch, `20261207000001` rolls back and re-applies cleanly, and a full rollback and fresh migration pass. That full rollback passes since `20261206000001`'s `down()` was split into two statements; TiDB cannot add a column and its index in one `ALTER TABLE` ([`TIDB-PRODUCTION.md`](TIDB-PRODUCTION.md), section 6). |

Production checks and the operator steps for applying the migration are in [`TIDB-PRODUCTION.md`](TIDB-PRODUCTION.md).

## 1. ER diagram

![Advisor Group MySQL ER diagram](ER-Diagram.svg)

| File | Purpose |
|---|---|
| [`ER-Diagram.mmd`](ER-Diagram.mmd) | Mermaid source (requires Mermaid 11 or later for the colour groups) |
| [`ER-Diagram.svg`](ER-Diagram.svg) | Scalable diagram for screens and documents |
| [`ER-Diagram.png`](ER-Diagram.png) | High-resolution image for slides and print |

**Legend:**
- **Blue:** access control.
- **Red:** enquiries and SMS.
- **Green:** sessions, login attempts and audit.
- **Grey, dashed:** Knex system tables. Knex manages these; they have no relationships.

**Key markers:** `PK` primary key, `FK` foreign key, `UK` unique key.

**Relationship notation:**
- `||--o{`: one-to-many where the parent is required.
- `|o--o{`: zero-or-one-to-many (the foreign key is nullable).

## 2. Tables

| # | Table | Group | Purpose | Rows |
|---|---|---|---|---|
| 1 | `businesses` | Enquiries | The six group businesses; `name` must equal the website form's interest value | Reference (6) |
| 2 | `enquiry_statuses` | Enquiries | Enquiry workflow states | Reference (4) |
| 3 | `enquiries` | Enquiries | One row per website enquiry; soft-deleted only | Grows |
| 4 | `enquiry_notes` | Enquiries | Admin notes on an enquiry | Grows |
| 5 | `sms_notifications` | Enquiries | SMS outbox: one row per send attempt | Grows |
| 6 | `roles` | Access | Admin roles | Reference (3) |
| 7 | `permissions` | Access | Permission codes | Reference (8) |
| 8 | `role_permissions` | Access | Which role has which permission | Reference |
| 9 | `admin_users` | Access | Admin accounts | Small |
| 10 | `admin_business_access` | Access | Which businesses a non-super admin may see | Small |
| 11 | `admin_sessions` | Operations | Server-side admin sessions | Small, rolling |
| 12 | `login_attempts` | Operations | Every admin login attempt | Grows |
| 13 | `audit_logs` | Operations | Append-only record of admin actions | Grows |
| 14 | `knex_migrations` | Knex | Applied migrations | System |
| 15 | `knex_migrations_lock` | Knex | Migration lock | System |

Reference data (businesses, statuses, roles, permissions, role–permission links) is created by migration `20261205000002_reference_data.js`, so every environment starts with the same approved values.

## 3. Normalisation audit

| Table | Primary key | 1NF | 2NF | 3NF | Notes |
|---|---|---|---|---|---|
| `businesses` | `id` | PASS | PASS | PASS | `slug` and `name` are both alternate unique keys |
| `enquiry_statuses` | `id` | PASS | PASS | PASS | `is_terminal` depends on `code`, but `code` is itself a unique key, so this is allowed |
| `roles` | `id` | PASS | PASS | PASS | |
| `permissions` | `id` | PASS | PASS | PASS | |
| `role_permissions` | `(role_id, permission_id)` | PASS | PASS | PASS | Link table with no other columns, so no partial dependency is possible |
| `admin_users` | `id` | PASS | PASS | PASS | `failed_login_count` and `locked_until` are account state, not values derivable from `login_attempts` |
| `admin_business_access` | `(admin_id, business_id)` | PASS | PASS | PASS | `granted_by` and `granted_at` describe the grant (the pair), not either half alone |
| `enquiries` | `id` | PASS | PASS | PASS | Business and status are foreign keys, with no copied names. Customer fields belong to each enquiry (see below). |
| `enquiry_notes` | `id` | PASS | PASS | PASS | |
| `sms_notifications` | `id` | PASS | PASS | PASS | The mobile number is not copied; it is read from the enquiry through a join |
| `admin_sessions` | `id` | PASS | PASS | PASS* | *`expires_at` is calculated as `created_at` + 8 hours (see below) |
| `login_attempts` | `id` | PASS | PASS | PASS | `email` has no foreign key on purpose, so attempts for unknown emails are still recorded |
| `audit_logs` | `id` | PASS* | PASS | **FAIL (strict)** | *`changes` is JSON. 3NF: see below. |
| `knex_migrations` | `id` | PASS | PASS | PASS | Managed by Knex |
| `knex_migrations_lock` | `index` | PASS | PASS | PASS | Managed by Knex |

**Overall:** 1NF **PASS**, 2NF **PASS**, 3NF **PASS** for 13 tables. `audit_logs` departs from strict 3NF on purpose, which is acceptable.

### Findings in detail
- **1NF.**
  - Every column holds a single value, and there are no repeating groups or comma-separated lists.
  - `admin_sessions.data` is JSON but holds one value, the CSRF secret.
  - `audit_logs.changes` is a JSON record of what changed. It is written once, never queried by field, and holds only IDs and codes, so it is accepted as a single log payload.
- **2NF.**
  - Only tables with composite primary keys can break 2NF: `role_permissions` and `admin_business_access`.
  - `role_permissions` has no other columns.
  - In `admin_business_access`, `granted_by` and `granted_at` depend on the whole (admin, business) pair.
  - No partial dependencies were found.
- **3NF: transitive dependency in `audit_logs`.**
  - In the application, each `action` always implies one `entity_type`: `auth.*` and `user.*` mean `admin_user`, `business.*` means `business`, and `enquiry.*` and `scope.denied` mean `enquiry`. So `id → action → entity_type`.
  - It is acceptable because audit rows are append-only and never updated, so no update anomaly can occur.
  - Storing `entity_type` lets the `(entity_type, entity_id)` index serve lookups such as "everything that happened to this enquiry".
- **3NF: calculated value in `admin_sessions`.**
  - `expires_at` is set from `created_at` plus the absolute session timeout.
  - It is stored so expiry can be indexed, and so existing sessions keep their original expiry if the policy changes.
  - It does not cause anomalies.
- **Customer data in `enquiries`.**
  - Name, mobile and email are stored with each enquiry; there is no separate customers table.
  - This is not a 3NF violation: the same mobile number may submit under different names or emails, so no column determines the others.
  - Repeat enquiries are allowed by design.

## 4. Keys and constraints

### Primary keys
- 11 application tables use a single-column key `id`. It is a surrogate key everywhere except `admin_sessions.id` (`CHAR(64)`), which is the SHA-256 hash of the session cookie.
- 2 application tables use **composite primary keys**:
  - `role_permissions (role_id, permission_id)`
  - `admin_business_access (admin_id, business_id)`
- Knex tables: `knex_migrations` uses `id`; `knex_migrations_lock` uses `index`.

### Unique constraints
| Table | Unique key | Columns |
|---|---|---|
| `businesses` | `uk_businesses_slug` | `slug` |
| `businesses` | `uk_businesses_name` | `name` (case-insensitive by collation, so `Loans` and `loans` cannot both exist) |
| `enquiry_statuses` | `uk_enquiry_statuses_code` | `code` |
| `roles` | `uk_roles_code` | `code` |
| `permissions` | `uk_permissions_code` | `code` |
| `admin_users` | `uk_admin_users_public_id` | `public_id` |
| `admin_users` | `uk_admin_users_email` | `email` |
| `enquiries` | `uk_enquiries_public_id` | `public_id` (the only enquiry ID exposed by the API) |

`enquiries.mobile` is deliberately **not** unique: one person may send several enquiries.

### Foreign keys (16)
| # | Child column | Parent | On delete | Cardinality |
|---|---|---|---|---|
| 1 | `admin_users.role_id` | `roles.id` | Restrict | Each admin has exactly 1 role; a role has 0..N admins |
| 2 | `admin_users.created_by` | `admin_users.id` (self) | Restrict | 0..1 creator; an admin creates 0..N admins |
| 3 | `role_permissions.role_id` | `roles.id` | Cascade | Roles ↔ permissions is many-to-many |
| 4 | `role_permissions.permission_id` | `permissions.id` | Cascade | (same link table) |
| 5 | `admin_business_access.admin_id` | `admin_users.id` | Cascade | Admins ↔ businesses is many-to-many |
| 6 | `admin_business_access.business_id` | `businesses.id` | Cascade | (same link table) |
| 7 | `admin_business_access.granted_by` | `admin_users.id` | Restrict | 0..1 granting admin per grant |
| 8 | `enquiries.business_id` | `businesses.id` | Restrict | 0..1 business per enquiry (NULL = Unassigned) |
| 9 | `enquiries.status_id` | `enquiry_statuses.id` | Restrict | Exactly 1 status per enquiry (default 1, `new`) |
| 10 | `enquiries.assigned_admin_id` | `admin_users.id` | Restrict | 0..1 assignee per enquiry |
| 11 | `enquiry_notes.enquiry_id` | `enquiries.id` | Restrict | An enquiry has 0..N notes |
| 12 | `enquiry_notes.admin_id` | `admin_users.id` | Restrict | Each note has exactly 1 author |
| 13 | `sms_notifications.enquiry_id` | `enquiries.id` | Restrict | An enquiry has 0..N SMS attempts |
| 14 | `sms_notifications.requested_by_admin_id` | `admin_users.id` | Restrict | 0..1 requesting admin (set for manual retries) |
| 15 | `admin_sessions.admin_id` | `admin_users.id` | Cascade | An admin has 0..N sessions |
| 16 | `audit_logs.admin_id` | `admin_users.id` | Set null | 0..1 acting admin per audit row |

### CHECK constraints
| Table | Constraint | Rule |
|---|---|---|
| `businesses` | `ck_businesses_slug` | `slug` is lower-case kebab-case |
| `enquiries` | `ck_enquiries_mobile` | `mobile` is exactly 10 digits |
| `enquiries` | `ck_enquiries_name` | `full_name` is not blank |
| `sms_notifications` | `ck_sms_retry_actor` | A `manual_retry` row must name the requesting admin |

**These four constraints exist on MySQL only.**
- On the production TiDB database they are absent, because `tidb_enable_check_constraint` is `OFF` (the TiDB default). TiDB supports CHECK constraints from v7.2.0, only with that variable `ON`.
- Turning the variable on later does not bring them back: a new migration must add them with `ALTER TABLE ... ADD CONSTRAINT`, after confirming that no existing row violates them.
- Until then, the API is the only enforcement in production. See [`TIDB-PRODUCTION.md`](TIDB-PRODUCTION.md), section 2.

### Are the relationships and delete rules right?
Yes; they match the application's data-lifecycle rules.
- **Nothing important is hard-deleted.**
  - Enquiries are soft-deleted (`deleted_at`).
  - Admins and businesses are deactivated (`is_active`).
  - "Restrict" therefore protects history: a business with enquiries, or an admin with notes or assignments, cannot be removed by accident.
- **Cascade is used only where child rows mean nothing without the parent:** access grants, sessions and role–permission links.
- **Set null** on `audit_logs.admin_id` keeps audit records even if an admin row were ever deleted.

## 5. Indexes

| Table | Index | Columns | Used for |
|---|---|---|---|
| `enquiries` | `ix_enquiries_created` | `deleted_at, created_at` | Admin list, newest first |
| `enquiries` | `ix_enquiries_business_created` | `business_id, deleted_at, created_at` | List filtered by business, and the business foreign key |
| `enquiries` | `ix_enquiries_status_created` | `status_id, created_at` | Filter by status, and the status foreign key |
| `enquiries` | `ix_enquiries_assigned` | `assigned_admin_id` | Assignee foreign key and filter |
| `enquiries` | `ix_enquiries_mobile` | `mobile` | SMS daily cap per mobile |
| `enquiry_notes` | `ix_enquiry_notes_enquiry` | `enquiry_id, created_at` | Notes of an enquiry, in order |
| `enquiry_notes` | `ix_enquiry_notes_admin` | `admin_id` | Author foreign key |
| `sms_notifications` | `ix_sms_enquiry` | `enquiry_id, created_at` | SMS history of an enquiry; daily cap join |
| `sms_notifications` | `ix_sms_status_created` | `status, created_at` | Outbox sweeper (pending rows) |
| `sms_notifications` | `ix_sms_attempted` | `attempted_at` | 24-hour attempt window |
| `sms_notifications` | `fk_sms_requested_by` | `requested_by_admin_id` | Foreign key |
| `admin_users` | `ix_admin_users_role` | `role_id` | Role foreign key |
| `admin_users` | `fk_admin_users_created_by` | `created_by` | Foreign key |
| `admin_business_access` | `ix_aba_business` | `business_id` | Reverse lookup, and the foreign key |
| `admin_business_access` | `fk_aba_granted_by` | `granted_by` | Foreign key |
| `role_permissions` | `ix_role_permissions_permission` | `permission_id` | Reverse lookup, and the foreign key |
| `admin_sessions` | `ix_sessions_admin` | `admin_id` | Revoke all sessions of an admin |
| `admin_sessions` | `ix_sessions_expires` | `expires_at` | Expiry |
| `login_attempts` | `ix_login_attempts_email` | `email, attempted_at` | Attempts per email |
| `login_attempts` | `ix_login_attempts_ip` | `ip_address, attempted_at` | Attempts per IP |
| `audit_logs` | `ix_audit_entity` | `entity_type, entity_id` | History of one record |
| `audit_logs` | `ix_audit_admin_created` | `admin_id, created_at` | Actions by one admin, and the foreign key |
| `audit_logs` | `ix_audit_created` | `created_at, id` | Audit list, newest first (R2, migration `20261207000001`) |
| `audit_logs` | `ix_audit_action_created` | `action, created_at, id` | Audit list filtered by action (R2, migration `20261207000001`) |

Every foreign-key column has an index (InnoDB requires one).

### Query plans checked with `EXPLAIN`
| Query | Plan |
|---|---|
| SMS 24-hour cap per mobile | Index lookups on `ix_enquiries_mobile` and `ix_sms_enquiry`. Good. |
| Admin enquiry list (all, by business, by assignee) | Uses `ix_enquiries_created`. Good at current volume. |
| Audit list, unfiltered (newest first) | Before R2: full scan plus sort, on MySQL and on TiDB (`TableFullScan` + `TopN`). With `ix_audit_created`: see "R2 index design" below. |
| Audit list filtered by `action` | Before R2: full scan plus sort on both. With `ix_audit_action_created`: see "R2 index design" below. |
| Session sweeper | Full scan. Acceptable: the sessions table is small. |
| Free-text enquiry search (`LIKE '%…%'`) | Scans the filtered rows. Acceptable at current volume. |

### R2 index design

Both list queries end in `ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`, and the filtered one adds
`WHERE a.action = ?`.

**Column order and `id`:**
- `(created_at, id)` and `(action, created_at, id)` match the full sort, so a query can read the newest rows in order and stop after one page.
- `id` is listed explicitly because the sort uses it to break ties between rows with the same `created_at`. Listing it makes the index order exactly the query's order on both engines.
- `(action, created_at)` alone would leave ties to be sorted; `(created_at)` alone relies on an InnoDB detail (the primary key is appended to secondary indexes) that TiDB's optimizer does not have to use.
- Both indexes are ascending and are read backwards for `DESC`. TiDB does not support descending indexes.
- Neither makes an existing index redundant:
  - `ix_audit_admin_created` backs the admin foreign key;
  - `ix_audit_entity` serves entity lookups.

**Measured on MySQL 8.0.46** (migration tests, 30,000 audit rows, 10 admins):
- **Both queries read their new index backwards with no sort:**
  - unfiltered: `Backward index scan` on `ix_audit_created`;
  - by action: `ref` on `ix_audit_action_created`.
  - Without the indexes (after rollback), both need `Using filesort`.
  - With only a few thousand rows, MySQL correctly prefers a full scan plus sort; it is cheap at that size.
- **MySQL caveat: with fewer than about 10 admin accounts, MySQL 8 joins `admin_users` with a hash join.**
  - A hash join always sorts the result, so the indexes cannot remove the sort for this query as written.
  - Measured: two admins, 20,000–100,000 audit rows.
  - The index itself is correct: forced, or with the `NO_BNL(u)` optimizer hint, the plan is a backward index scan with no sort.
  - Production runs TiDB, whose optimizer pushes the `ORDER BY ... LIMIT` below the `LEFT JOIN` to `audit_logs` before joining, so this MySQL behaviour does not apply there. Confirmed on a disposable TiDB v8.5.1 database with 2 and 10 admins ([`TIDB-PRODUCTION.md`](TIDB-PRODUCTION.md), section 6). Check production with the post-migration `EXPLAIN` in section 4.5.
  - If an engine-independent plan is wanted, the follow-up is a small change to the audit query (R9). It is not done here because it changes application code.

## 6. Rules enforced by the application only

These rules span tables or depend on business logic, so the API enforces them rather than the database. They are safe as long as every write goes through the API.
- An enquiry's assignee must have access to the enquiry's business.
- A super admin holds no per-business grants; they are removed when the role changes.
- Interest names match `businesses.name` exactly and case-sensitively. The lookup uses binary collation; the unique key itself is case-insensitive.
- **Phase 8 field rules:**
  - name: 2–100 characters;
  - mobile: no single repeated digit;
  - email and message: **required** and not blank. The database also enforces `NOT NULL` once migration `20261207000001` is applied; "not blank" is enforced by the API only.
- `sms_notifications.status_reason` comes from a fixed set (`no_api_key`, `sms_disabled`, `daily_cap`, `provider_error`, `timeout`, `unknown_outcome`). `sms_disabled` means SMS sending is switched off in code (`SECURITY.sms.sendingEnabled` in `src/config/security.js`); no provider call was made.
- `audit_logs.entity_id` refers to different tables depending on `entity_type`, so it cannot have a foreign key. This is intentional: audit history survives any deletion.

## 7. Missing referential integrity

None. Every column that should reference another table has a foreign key. The only columns without one are deliberate:
- `login_attempts.email`: attempts for unknown emails must be recorded too.
- `audit_logs.entity_id`: polymorphic reference.
- The two Knex system tables.

## 8. Issues and recommendations

| # | Priority | Issue | Recommendation |
|---|---|---|---|
| R1 | Before go-live | `enquiries.email` and `enquiries.message` are nullable, but the API now requires both (Phase 8). A write that bypasses the API, such as an import or a manual insert, could store incomplete enquiries. | **Implemented, not yet applied to production:** migration `20261207000001` makes both `NOT NULL`. A not-blank CHECK was left out, because TiDB ignores CHECK constraints while `tidb_enable_check_constraint` is `OFF`. The migration refuses to run while any row holds NULL; production had 6 rows and none were NULL or blank on 2026-12-07. |
| R2 | Before go-live | Listing audit records has no supporting index (full scan plus sort, which grows with the log). Confirmed on TiDB: `TableFullScan` + `TopN`. | **Implemented, not yet applied to production:** `ix_audit_created (created_at, id)` and `ix_audit_action_created (action, created_at, id)` in migration `20261207000001`. See "R2 index design" in section 5. |
| R3 | Soon after go-live | `login_attempts`, `audit_logs`, `admin_sessions` and `sms_notifications` are never cleaned up. | Agree a retention period per table, for example sessions 30 days after expiry, login attempts 90 days, and SMS and audit records per your compliance needs. Then add a scheduled cleanup job. A `login_attempts` cleanup also needs an index on `attempted_at`. |
| R4 | Optional | Listing a single assignee's enquiries uses the general date index. | Add `enquiries (assigned_admin_id, deleted_at, created_at)` if assignee lists become large. |
| R5 | Optional | The session sweeper scans the whole sessions table. | Add `admin_sessions (revoked_at, last_activity_at)` if the table grows. |
| R6 | Optional | Free-text search uses `LIKE '%…%'` across five columns. | Consider a FULLTEXT index if enquiry volume grows large. |
| R7 | Optional | `sms_notifications.status_reason` is free text in the database. | Change it to an `ENUM` or add a `CHECK` with the fixed set of reasons. |
| R8 | Not recommended now | UUIDs are stored as `CHAR(36)`. | `BINARY(16)` saves space but is not worth the change at this scale. |
| R9 | Optional | On MySQL with very few admin accounts, the audit list joins `admin_users` by hash join and sorts despite R2's index (section 5). | Select the page of audit rows in a derived table (`ORDER BY ... LIMIT` inside), then join `admin_users`; or add the `NO_BNL(u)` hint. Needs an application-code change and approval. Check production with the TiDB `EXPLAIN` first. |
| R10 | Before relying on database-level rules | The 4 CHECK constraints are not enforced on TiDB, and foreign-key enforcement is unverified. | Run the checks in [`TIDB-PRODUCTION.md`](TIDB-PRODUCTION.md), section 4. If wanted, the cluster owner enables `tidb_enable_check_constraint`, and a new migration adds the CHECK constraints again. |

## 9. Production suitability

**The design is suitable for production.**
- **Structure:** the tables are normalised (1NF and 2NF throughout; 3NF with one documented, intentional exception), keys are well chosen, and all 16 relationships have the correct cardinality and delete rules.
- **Protection of history:** soft deletes and restrictive foreign keys protect enquiries and audit history.
- **Performance:** the hot paths (enquiry submission, admin lists, SMS cap) use their indexes.
- **Consistency:** InnoDB, `utf8mb4` and UTC timestamps are used throughout.

Recommendations **R1** and **R2** are implemented in migration `20261207000001`: small, additive and data-preserving, and tested on MySQL 8.0, including rollback. Apply it to production using the steps in [`TIDB-PRODUCTION.md`](TIDB-PRODUCTION.md), section 5.

**Before relying on database-level rules in production**, run the TiDB checks (R10): CHECK constraints are not enforced there, and foreign-key enforcement has not yet been verified. **R3** (retention) should be decided soon after launch. Nothing else blocks production.

## 10. Updating the diagram

The ER diagram is drawn by hand from the migrations; it is not generated from them. When a migration changes the schema:
1. Update `ER-Diagram.mmd`.
2. Re-render the SVG and PNG with Mermaid 11 or later, for example with the Mermaid CLI (`mmdc`) or [mermaid.live](https://mermaid.live).
3. Update sections 2–5 of this document, and the MySQL/TiDB comparison table at the top when a change behaves differently on TiDB.

The diagram source lists relationships before tables, and the groups are declared in the order operations, access, enquiries. That order gives a layout where no relationship label is hidden behind a table, so keep it when editing.
