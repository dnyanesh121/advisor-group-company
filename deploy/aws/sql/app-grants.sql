-- Least-privilege grants for the APPLICATION account (DB_USER) on TiDB Cloud or MySQL 8.
-- Run once as an administrator over TLS, after the migrations have created the tables.
-- Replace <app-user> (on TiDB Cloud Serverless/Starter it carries the cluster prefix,
-- for example '<prefix>.fa_app') and the password placeholder; never commit real values.
-- Verified 2026-12-12 on a local MySQL 8.0 database: every API flow (enquiry, login, per-source
-- lockout, sessions, enquiry management, notes, assignment, export, user and business
-- administration, audit log, logout-all) and both background sweepers work with exactly these
-- grants. See backend-mysql/docs/DEPLOYMENT_AWS.md section 4.2. Not yet run on TiDB Cloud.
--
-- CREATE USER '<app-user>'@'%' IDENTIFIED BY '<generated-password>' REQUIRE SSL;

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
