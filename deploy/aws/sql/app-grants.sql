-- Least-privilege grants for the APPLICATION account (DB_USER) on Amazon RDS for MySQL 8.4.
-- Run once as the RDS master user over TLS, AFTER the migrations have created the tables
-- (table-level grants need the tables). The account itself comes from db-users.sql.
-- Replace <app-user>; never commit real values.
-- Verified 2026-12-12 on a local MySQL 8.0 database: every API flow (enquiry, login, per-source
-- lockout, sessions, enquiry management, notes, assignment, export, user and business
-- administration, audit log, logout-all) and both background sweepers work with exactly these
-- grants; on MySQL 8.4.13 the grants apply and the account is refused without TLS.
-- See backend-mysql/docs/DEPLOYMENT_AWS.md section 4.2.
--
-- (account created by db-users.sql: CREATE USER '<app-user>'@'%' ... REQUIRE SSL)

GRANT SELECT                 ON advisor_group_company.roles                 TO '<app-user>'@'%';
GRANT SELECT                 ON advisor_group_company.permissions           TO '<app-user>'@'%';
GRANT SELECT                 ON advisor_group_company.role_permissions      TO '<app-user>'@'%';
GRANT SELECT                 ON advisor_group_company.enquiry_statuses      TO '<app-user>'@'%';
GRANT SELECT, INSERT, UPDATE ON advisor_group_company.businesses            TO '<app-user>'@'%';
GRANT SELECT, INSERT, UPDATE ON advisor_group_company.admin_users           TO '<app-user>'@'%';
GRANT SELECT, INSERT, UPDATE ON advisor_group_company.enquiries             TO '<app-user>'@'%';
GRANT SELECT, INSERT, UPDATE ON advisor_group_company.sms_notifications     TO '<app-user>'@'%';
GRANT SELECT, INSERT, UPDATE ON advisor_group_company.admin_sessions        TO '<app-user>'@'%';
GRANT SELECT, INSERT, DELETE ON advisor_group_company.admin_business_access TO '<app-user>'@'%';
GRANT SELECT, INSERT         ON advisor_group_company.enquiry_notes         TO '<app-user>'@'%';
GRANT SELECT, INSERT         ON advisor_group_company.audit_logs            TO '<app-user>'@'%';
-- SELECT is needed by the per-source login lockout (counts recent failures).
GRANT SELECT, INSERT         ON advisor_group_company.login_attempts        TO '<app-user>'@'%';

SHOW GRANTS FOR '<app-user>'@'%';
