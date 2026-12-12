# 6. Database Schema and Relationships

| | |
|---|---|
| Documented commit | `3353a37` |
| Source of truth | `backend-mysql/src/db/migrations/` (4 Knex migrations) |
| Further design notes | `backend-mysql/docs/database/DATABASE-DESIGN.md`, `ER-Diagram.mmd`, `TIDB-PRODUCTION.md` |
| Engines | MySQL 8.0 (development, CI); TiDB Cloud (production) |

All 13 tables use `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`. Timestamps are `DATETIME(3)` in UTC, because every connection sets `time_zone = '+00:00'`.

## 6.1 Migrations

| # | File | Content | Reversible |
|---|---|---|---|
| 1 | `20261205000001_initial_schema.js` | Creates the 13 tables, keys, 16 foreign keys and 4 CHECK constraints | `down` drops all tables (development/test only) |
| 2 | `20261205000002_reference_data.js` | 6 businesses, 4 statuses, 3 roles, 8 permissions, role-permission map | `down` deletes reference rows (fails if real data references them) |
| 3 | `20261206000001_drop_legacy_mongo_id.js` | Drops `enquiries.legacy_mongo_id` and its unique key. **Refuses to run if any value is present** | `down` re-adds column and key in two statements (TiDB compatible) |
| 4 | `20261207000001_enquiry_required_fields_audit_indexes.js` | `enquiries.email` and `enquiries.message` become `NOT NULL` (**refuses if any NULL exists**); adds `ix_audit_created (created_at, id)` and `ix_audit_action_created (action, created_at, id)` to `audit_logs`. Idempotent; one DDL change per statement | `down` drops the indexes and makes the columns nullable |

Commands: `npm run migrate`, `npm run migrate:status`, `npm run migrate:rollback` (guarded; see page 15). `NODE_ENV` must be set explicitly for every migration command.

> Whether migration 4 has been applied to the production TiDB database could not be verified from the repository (see page 16).

## 6.2 Entity-relationship diagram

```mermaid
erDiagram
    businesses ||--o{ enquiries : "classifies (NULL = Unassigned)"
    businesses ||--o{ admin_business_access : "granted in"
    enquiry_statuses ||--o{ enquiries : "status"
    roles ||--o{ role_permissions : has
    permissions ||--o{ role_permissions : "granted by"
    roles ||--o{ admin_users : "role of"
    admin_users ||--o{ admin_business_access : "has grants"
    admin_users ||--o{ enquiries : "assigned to"
    admin_users ||--o{ enquiry_notes : writes
    admin_users ||--o{ admin_sessions : owns
    admin_users ||--o{ audit_logs : "acts in"
    admin_users ||--o{ sms_notifications : "requests retry"
    admin_users |o--o{ admin_users : "created_by"
    enquiries ||--o{ enquiry_notes : has
    enquiries ||--o{ sms_notifications : "outbox rows"

    businesses {
        SMALLINT id PK
        VARCHAR slug UK
        VARCHAR name UK
        BOOLEAN is_active
        SMALLINT sort_order
    }
    enquiry_statuses {
        TINYINT id PK
        VARCHAR code UK
        VARCHAR label
        BOOLEAN is_terminal
    }
    roles {
        TINYINT id PK
        VARCHAR code UK
        VARCHAR name
    }
    permissions {
        SMALLINT id PK
        VARCHAR code UK
        VARCHAR description
    }
    role_permissions {
        TINYINT role_id PK,FK
        SMALLINT permission_id PK,FK
    }
    admin_users {
        INT id PK
        CHAR public_id UK
        VARCHAR email UK
        VARCHAR full_name
        VARCHAR password_hash
        TINYINT role_id FK
        BOOLEAN is_active
        SMALLINT failed_login_count
        DATETIME locked_until
        DATETIME password_changed_at
        DATETIME last_login_at
        INT created_by FK
    }
    admin_business_access {
        INT admin_id PK,FK
        SMALLINT business_id PK,FK
        INT granted_by FK
        DATETIME granted_at
    }
    enquiries {
        BIGINT id PK
        CHAR public_id UK
        SMALLINT business_id FK
        TINYINT status_id FK
        INT assigned_admin_id FK
        VARCHAR full_name
        CHAR mobile
        VARCHAR email
        VARCHAR subject
        TEXT message
        DATETIME deleted_at
    }
    enquiry_notes {
        BIGINT id PK
        BIGINT enquiry_id FK
        INT admin_id FK
        TEXT note
    }
    sms_notifications {
        BIGINT id PK
        BIGINT enquiry_id FK
        ENUM trigger_type
        INT requested_by_admin_id FK
        ENUM status
        VARCHAR status_reason
    }
    admin_sessions {
        CHAR id PK "SHA-256 hex"
        INT admin_id FK
        JSON data "CSRF token"
        DATETIME expires_at
        DATETIME revoked_at
    }
    login_attempts {
        BIGINT id PK
        VARCHAR email
        VARBINARY ip_address
        BOOLEAN succeeded
    }
    audit_logs {
        BIGINT id PK
        INT admin_id FK
        VARCHAR action
        VARCHAR entity_type
        VARCHAR entity_id
        JSON changes
        CHAR request_id
    }
```

`login_attempts` has no foreign keys.

## 6.3 Table reference

### `businesses`
| Column | Type | Notes |
|---|---|---|
| `id` | SMALLINT UNSIGNED AI | PK |
| `slug` | VARCHAR(50) | Unique; CHECK `^[a-z0-9]+(-[a-z0-9]+)*$` |
| `name` | VARCHAR(100) | Unique; must equal the website `interest` value |
| `is_active` | BOOLEAN | Default TRUE |
| `sort_order` | SMALLINT UNSIGNED | Default 0 |
| `created_at`, `updated_at` | DATETIME(3) | Defaults / on update |

### `enquiry_statuses` (reference)
`id` TINYINT PK, `code` VARCHAR(30) unique, `label` VARCHAR(50), `is_terminal` BOOLEAN, `sort_order` TINYINT.

### `roles` (reference)
`id` TINYINT PK, `code` VARCHAR(30) unique, `name` VARCHAR(60).

### `permissions` (reference)
`id` SMALLINT PK, `code` VARCHAR(60) unique, `description` VARCHAR(200).

### `role_permissions`
PK (`role_id`, `permission_id`); both FKs `ON DELETE CASCADE`; index `ix_role_permissions_permission`.

### `admin_users`
| Column | Type | Notes |
|---|---|---|
| `id` | INT UNSIGNED AI | PK (internal) |
| `public_id` | CHAR(36) | Unique UUID used by the API |
| `email` | VARCHAR(254) | Unique, stored lower-case |
| `full_name` | VARCHAR(100) | |
| `password_hash` | VARCHAR(255) | argon2id |
| `role_id` | TINYINT UNSIGNED | FK → `roles` |
| `is_active` | BOOLEAN | Default TRUE |
| `failed_login_count` | SMALLINT UNSIGNED | Lockout counter |
| `locked_until` | DATETIME(3) NULL | |
| `password_changed_at` | DATETIME(3) NULL | NULL = temporary password (must change) |
| `last_login_at` | DATETIME(3) NULL | |
| `created_by` | INT UNSIGNED NULL | FK → `admin_users` |
| `created_at`, `updated_at` | DATETIME(3) | |

### `admin_business_access`
PK (`admin_id`, `business_id`); `granted_by` FK → `admin_users`; `granted_at`. FKs to `admin_users` and `businesses` use `ON DELETE CASCADE`.

### `enquiries`
| Column | Type | Notes |
|---|---|---|
| `id` | BIGINT UNSIGNED AI | PK |
| `public_id` | CHAR(36) | Unique UUID |
| `business_id` | SMALLINT UNSIGNED NULL | FK → `businesses`; NULL = Unassigned |
| `status_id` | TINYINT UNSIGNED | FK → `enquiry_statuses`; default 1 (`new`) |
| `assigned_admin_id` | INT UNSIGNED NULL | FK → `admin_users` |
| `full_name` | VARCHAR(100) | CHECK `CHAR_LENGTH(TRIM(full_name)) > 0` |
| `mobile` | CHAR(10) | CHECK `^[0-9]{10}$` |
| `email` | VARCHAR(254) | NOT NULL after migration 4 |
| `subject` | VARCHAR(150) NULL | |
| `message` | TEXT | NOT NULL after migration 4; application limit 2000 |
| `deleted_at` | DATETIME(3) NULL | Soft delete |
| `created_at`, `updated_at` | DATETIME(3) | |

Indexes: `ix_enquiries_created (deleted_at, created_at)`, `ix_enquiries_business_created (business_id, deleted_at, created_at)`, `ix_enquiries_status_created (status_id, created_at)`, `ix_enquiries_assigned`, `ix_enquiries_mobile`.

### `enquiry_notes`
`id` BIGINT PK, `enquiry_id` FK → `enquiries`, `admin_id` FK → `admin_users`, `note` TEXT, `created_at`. Index `(enquiry_id, created_at)`.

### `sms_notifications` (durable outbox, one row per attempt)
| Column | Type | Notes |
|---|---|---|
| `provider` | VARCHAR(30) | Default `fast2sms` |
| `template_code` | VARCHAR(50) | Default `enquiry_ack` |
| `trigger_type` | ENUM(`submission`,`manual_retry`) | |
| `requested_by_admin_id` | INT NULL | FK; CHECK: required unless `trigger_type = 'submission'` |
| `status` | ENUM(`pending`,`sending`,`sent`,`failed`,`skipped`) | Default `pending` |
| `status_reason` | VARCHAR(50) NULL | e.g. `sms_disabled`, `no_api_key`, `daily_cap`, `provider_error`, `timeout`, `unknown_outcome` |
| `provider_request_id` | VARCHAR(100) NULL | |
| `error_message` | VARCHAR(500) NULL | Sanitised; never the API key |
| `claimed_at`, `attempted_at`, `completed_at` | DATETIME(3) NULL | `attempted_at` counts toward the 24 h cap |

Indexes: `(enquiry_id, created_at)`, `(status, created_at)`, `(attempted_at)`.

### `admin_sessions`
`id` CHAR(64) PK (SHA-256 hex of the cookie token; the raw token is never stored), `admin_id` FK (`ON DELETE CASCADE`), `data` JSON (CSRF token only), `ip_address` VARBINARY(16), `user_agent` VARCHAR(255), `created_at`, `last_activity_at`, `expires_at`, `revoked_at`.

### `login_attempts`
`id`, `email` VARCHAR(254), `ip_address` VARBINARY(16), `succeeded` BOOLEAN, `attempted_at`. Indexes `(email, attempted_at)`, `(ip_address, attempted_at)`.

### `audit_logs`
`id`, `admin_id` FK (`ON DELETE SET NULL`), `action` VARCHAR(50), `entity_type` VARCHAR(50), `entity_id` VARCHAR(36), `changes` JSON (IDs and codes only; never customer PII, passwords or tokens), `ip_address`, `request_id` CHAR(36), `created_at`. Indexes: `ix_audit_entity`, `ix_audit_admin_created`, plus `ix_audit_created` and `ix_audit_action_created` from migration 4.

## 6.4 Reference data (migration 2)

**Businesses**

| slug | name | sort_order |
|---|---|---|
| `group-of-companies` | Group of Companies | 1 |
| `insurance` | Insurance | 2 |
| `mutual-funds` | Mutual Funds | 3 |
| `loans` | Loans | 4 |
| `real-estate` | Real Estate | 5 |
| `web-digital` | Web and Digital | 6 |

**Statuses:** 1 `new`, 2 `in_progress`, 3 `closed` (terminal), 4 `spam` (terminal).

**Roles and permissions**

| Permission (id) | super_admin | admin | viewer |
|---|:-:|:-:|:-:|
| `enquiries.read` (1) | ✔ | ✔ | ✔ |
| `enquiries.update` (2) | ✔ | ✔ | |
| `enquiries.delete` (3) | ✔ | | |
| `enquiries.export` (4) | ✔ | ✔ | |
| `enquiries.classify` (5) | ✔ | | |
| `users.manage` (6) | ✔ | | |
| `businesses.manage` (7) | ✔ | | |
| `audit.read` (8) | ✔ | | |

## 6.5 TiDB compatibility notes

| Topic | Effect | Handling in code |
|---|---|---|
| CHECK constraints | Not enforced while `tidb_enable_check_constraint=OFF` | Same rules enforced by application validation |
| Snapshot reads in transactions | Plain reads see the transaction start snapshot | Locking reads (`FOR UPDATE`, single table) for read-modify-write |
| `FOR UPDATE OF` | Rejected before TiDB v8.5.6 | Not used |
| Multiple changes in one `ALTER` | Rejected before TiDB v6.2 | One change per statement in migrations 3 and 4 |
| `START TRANSACTION … READ ONLY` with snapshot | – | CSV export uses `START TRANSACTION WITH CONSISTENT SNAPSHOT` only |
| `GET_LOCK` | Used for the per-mobile SMS cap | Requires TiDB support for user-level locks (tested in local TiDB v8.5) |

## 6.6 Database accounts (least privilege)

| Account | Used by | Rights |
|---|---|---|
| Application (`DB_USER`) | API process | Data rights only (below) |
| Migration (`DB_MIGRATION_USER`, optional; both user and password or neither) | `npm run migrate`, `migrate:status`, `migrate:rollback` (pool of at most 5) | Proposed in `DEPLOYMENT_AWS.md` §4.2: SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES |

Application grant set (`deploy/aws/sql/app-grants.sql`). Tested locally against MySQL 8 and TiDB during the readiness audit, and again on 2026-12-12 against MySQL 8.0 with every API flow after the lockout change:

| Tables | Privileges |
|---|---|
| `businesses`, `admin_users`, `enquiries`, `sms_notifications`, `admin_sessions` | SELECT, INSERT, UPDATE |
| `admin_business_access` | SELECT, INSERT, DELETE |
| `enquiry_notes`, `audit_logs` | SELECT, INSERT |
| `login_attempts` | SELECT, INSERT (SELECT is new: the per-source lockout counts recent failures) |
| `roles`, `permissions`, `role_permissions`, `enquiry_statuses` | SELECT |

`DEPLOYMENT_AWS.md` §4.2 now uses this table-level set (the earlier database-wide proposal was dropped). A unit test (`tests/unit/deployConfig.test.js`) fails if a migration adds a table that the grant file does not cover. `npm run admin:create` uses the application account. No DELETE on enquiries or audit logs: deletes are soft and the audit log is append-only. The grants actually in place in production TiDB could not be verified (page 16).
