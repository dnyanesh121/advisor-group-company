'use strict';

/**
 * Initial schema: the 13 tables of MySQL Migration Design V3.3 §3.5, verbatim.
 * Column sizes marked PROVISIONAL (enquiries.full_name, subject) are pending the
 * AS1 field-length measurement (E13). A later migration finalises them; strict
 * sql_mode guarantees nothing is ever silently truncated in the meantime.
 */

const TABLES = Object.freeze(['businesses', 'enquiry_statuses', 'roles', 'permissions', 'role_permissions', 'admin_users', 'admin_business_access', 'enquiries', 'enquiry_notes', 'sms_notifications', 'admin_sessions', 'login_attempts', 'audit_logs']);

const STATEMENTS = [
  `CREATE TABLE businesses (
  id            SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  slug          VARCHAR(50)  NOT NULL,
  name          VARCHAR(100) NOT NULL,
  is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
  sort_order    SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uk_businesses_slug (slug),
  UNIQUE KEY uk_businesses_name (name),
  CONSTRAINT ck_businesses_slug CHECK (slug REGEXP '^[a-z0-9]+(-[a-z0-9]+)*$')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE enquiry_statuses (
  id            TINYINT UNSIGNED NOT NULL,
  code          VARCHAR(30) NOT NULL,
  label         VARCHAR(50) NOT NULL,
  is_terminal   BOOLEAN     NOT NULL DEFAULT FALSE,
  sort_order    TINYINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uk_enquiry_statuses_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE roles (
  id            TINYINT UNSIGNED NOT NULL,
  code          VARCHAR(30)  NOT NULL,
  name          VARCHAR(60)  NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_roles_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE permissions (
  id            SMALLINT UNSIGNED NOT NULL,
  code          VARCHAR(60)  NOT NULL,
  description   VARCHAR(200) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_permissions_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE role_permissions (
  role_id       TINYINT UNSIGNED  NOT NULL,
  permission_id SMALLINT UNSIGNED NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  KEY ix_role_permissions_permission (permission_id),
  CONSTRAINT fk_rp_role FOREIGN KEY (role_id) REFERENCES roles (id) ON DELETE CASCADE,
  CONSTRAINT fk_rp_permission FOREIGN KEY (permission_id) REFERENCES permissions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE admin_users (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id           CHAR(36)     NOT NULL,
  email               VARCHAR(254) NOT NULL,           -- stored lower-cased
  full_name           VARCHAR(100) NOT NULL,
  password_hash       VARCHAR(255) NOT NULL,           -- argon2id
  role_id             TINYINT UNSIGNED NOT NULL,
  is_active           BOOLEAN      NOT NULL DEFAULT TRUE,
  failed_login_count  SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until        DATETIME(3)  NULL,
  password_changed_at DATETIME(3)  NULL,               -- NULL = temporary password (AS9)
  last_login_at       DATETIME(3)  NULL,
  created_by          INT UNSIGNED NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uk_admin_users_public_id (public_id),
  UNIQUE KEY uk_admin_users_email (email),
  KEY ix_admin_users_role (role_id),
  CONSTRAINT fk_admin_users_role FOREIGN KEY (role_id) REFERENCES roles (id),
  CONSTRAINT fk_admin_users_created_by FOREIGN KEY (created_by) REFERENCES admin_users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE admin_business_access (
  admin_id      INT UNSIGNED      NOT NULL,
  business_id   SMALLINT UNSIGNED NOT NULL,
  granted_by    INT UNSIGNED      NULL,
  granted_at    DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (admin_id, business_id),
  KEY ix_aba_business (business_id),
  CONSTRAINT fk_aba_admin FOREIGN KEY (admin_id) REFERENCES admin_users (id) ON DELETE CASCADE,
  CONSTRAINT fk_aba_business FOREIGN KEY (business_id) REFERENCES businesses (id) ON DELETE CASCADE,
  CONSTRAINT fk_aba_granted_by FOREIGN KEY (granted_by) REFERENCES admin_users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE enquiries (
  id                 BIGINT UNSIGNED   NOT NULL AUTO_INCREMENT,
  public_id          CHAR(36)          NOT NULL,
  business_id        SMALLINT UNSIGNED NULL,           -- NULL = Unassigned (C8)
  status_id          TINYINT UNSIGNED  NOT NULL DEFAULT 1,  -- 1 = new
  assigned_admin_id  INT UNSIGNED      NULL,
  full_name          VARCHAR(100)      NOT NULL,       -- PROVISIONAL size, final after AS1 measurement (E13)
  mobile             CHAR(10)          NOT NULL,
  email              VARCHAR(254)      NULL,
  subject            VARCHAR(150)      NULL,           -- PROVISIONAL size, final after AS1 measurement (E13)
  message            TEXT              NULL,           -- app limit PROVISIONAL, final after AS1 measurement (E13)
  legacy_mongo_id    CHAR(24)          NULL,
  deleted_at         DATETIME(3)       NULL,           -- soft delete (D3)
  created_at         DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uk_enquiries_public_id (public_id),
  UNIQUE KEY uk_enquiries_legacy_mongo_id (legacy_mongo_id),
  KEY ix_enquiries_created (deleted_at, created_at),
  KEY ix_enquiries_business_created (business_id, deleted_at, created_at),
  KEY ix_enquiries_status_created (status_id, created_at),
  KEY ix_enquiries_assigned (assigned_admin_id),
  KEY ix_enquiries_mobile (mobile),
  CONSTRAINT fk_enquiries_business FOREIGN KEY (business_id) REFERENCES businesses (id),
  CONSTRAINT fk_enquiries_status FOREIGN KEY (status_id) REFERENCES enquiry_statuses (id),
  CONSTRAINT fk_enquiries_assigned FOREIGN KEY (assigned_admin_id) REFERENCES admin_users (id),
  CONSTRAINT ck_enquiries_mobile CHECK (mobile REGEXP '^[0-9]{10}$'),
  CONSTRAINT ck_enquiries_name CHECK (CHAR_LENGTH(TRIM(full_name)) > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE enquiry_notes (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  enquiry_id    BIGINT UNSIGNED NOT NULL,
  admin_id      INT UNSIGNED    NOT NULL,
  note          TEXT            NOT NULL,
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_enquiry_notes_enquiry (enquiry_id, created_at),
  KEY ix_enquiry_notes_admin (admin_id),
  CONSTRAINT fk_notes_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries (id),
  CONSTRAINT fk_notes_admin FOREIGN KEY (admin_id) REFERENCES admin_users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE sms_notifications (                  -- durable outbox, one row per attempt (D5)
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  enquiry_id            BIGINT UNSIGNED NOT NULL,
  provider              VARCHAR(30)  NOT NULL DEFAULT 'fast2sms',
  template_code         VARCHAR(50)  NOT NULL DEFAULT 'enquiry_ack',   -- existing template, all businesses
  trigger_type          ENUM('submission','manual_retry') NOT NULL,
  requested_by_admin_id INT UNSIGNED NULL,
  status                ENUM('pending','sending','sent','failed','skipped') NOT NULL DEFAULT 'pending',
  status_reason         VARCHAR(50)  NULL,   -- no_api_key | daily_cap | provider_error | timeout | unknown_outcome
  provider_request_id   VARCHAR(100) NULL,
  error_message         VARCHAR(500) NULL,   -- sanitised, never the API key
  claimed_at            DATETIME(3)  NULL,
  attempted_at          DATETIME(3)  NULL,   -- set when the provider call starts, counts toward the cap
  completed_at          DATETIME(3)  NULL,
  created_at            DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at            DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_sms_enquiry (enquiry_id, created_at),
  KEY ix_sms_status_created (status, created_at),
  KEY ix_sms_attempted (attempted_at),
  CONSTRAINT fk_sms_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries (id),
  CONSTRAINT fk_sms_requested_by FOREIGN KEY (requested_by_admin_id) REFERENCES admin_users (id),
  CONSTRAINT ck_sms_retry_actor CHECK (trigger_type = 'submission' OR requested_by_admin_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE admin_sessions (
  id                CHAR(64)     NOT NULL,             -- SHA-256 hex of the cookie session id
  admin_id          INT UNSIGNED NOT NULL,
  data              JSON         NOT NULL,             -- CSRF secret only
  ip_address        VARBINARY(16) NULL,
  user_agent        VARCHAR(255) NULL,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_activity_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),  -- idle 30 min (D6)
  expires_at        DATETIME(3)  NOT NULL,                              -- created_at + 8 h (D6)
  revoked_at        DATETIME(3)  NULL,
  PRIMARY KEY (id),
  KEY ix_sessions_admin (admin_id),
  KEY ix_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_admin FOREIGN KEY (admin_id) REFERENCES admin_users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE login_attempts (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email         VARCHAR(254)  NOT NULL,
  ip_address    VARBINARY(16) NULL,
  succeeded     BOOLEAN       NOT NULL,
  attempted_at  DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_login_attempts_email (email, attempted_at),
  KEY ix_login_attempts_ip (ip_address, attempted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,

  `CREATE TABLE audit_logs (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  admin_id      INT UNSIGNED  NULL,
  action        VARCHAR(50)   NOT NULL,
  entity_type   VARCHAR(50)   NOT NULL,
  entity_id     VARCHAR(36)   NULL,
  changes       JSON          NULL,       -- ids/codes only, never customer PII, passwords or tokens
  ip_address    VARBINARY(16) NULL,
  request_id    CHAR(36)      NULL,
  created_at    DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_audit_entity (entity_type, entity_id),
  KEY ix_audit_admin_created (admin_id, created_at),
  CONSTRAINT fk_audit_admin FOREIGN KEY (admin_id) REFERENCES admin_users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
];

exports.up = async function up(knex) {
  for (const sql of STATEMENTS) {
    await knex.raw(sql);
  }
};

exports.down = async function down(knex) {
  // Development/test only. Never run against production data.
  for (const table of [...TABLES].reverse()) {
    await knex.schema.dropTableIfExists(table);
  }
};

exports.TABLES = TABLES;
