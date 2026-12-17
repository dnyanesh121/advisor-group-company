-- Database and the two least-privilege accounts on Amazon RDS for MySQL 8.4 (fresh database).
-- Run ONCE as the RDS master user over TLS, BEFORE the migrations (GO_LIVE_PRODUCTION.md
-- phase D). The application grants come AFTER the migrations, from app-grants.sql, because
-- table-level grants need the tables to exist.
--
-- Replace the placeholders; never commit real values. Generate passwords of letters and digits
-- only (for example: openssl rand -hex 24): render-secrets.sh and run-migrations.sh refuse
-- spaces, quotes, $, # and backslashes, which systemd environment files cannot hold safely.
-- Put each password straight into Secrets Manager (fa-api/prod/runtime, fa-api/prod/migration):
-- never into a ticket, chat, shell history or this file.
--
-- Both accounts use the MySQL 8.4 default authentication (caching_sha2_password) and REQUIRE
-- SSL. Where they may connect from is limited by the RDS security group (3306 from the API
-- instance's security group only), so the host part stays '%'.

CREATE DATABASE IF NOT EXISTS advisor_group_company
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- Runtime account (DB_USER in fa-api/prod/runtime). Gets table-level data grants only, from
-- app-grants.sql after the migrations. No DDL, never the master user.
CREATE USER IF NOT EXISTS '<app-user>'@'%' IDENTIFIED BY '<app-password>' REQUIRE SSL;

-- Migration account (DB_MIGRATION_USER in fa-api/prod/migration). Used only by
-- run-migrations.sh: creates and alters the schema and inserts the reference data.
CREATE USER IF NOT EXISTS '<migration-user>'@'%' IDENTIFIED BY '<migration-password>' REQUIRE SSL;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES
  ON advisor_group_company.* TO '<migration-user>'@'%';

SHOW GRANTS FOR '<app-user>'@'%';
SHOW GRANTS FOR '<migration-user>'@'%';
