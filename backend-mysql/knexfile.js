'use strict';

// Used by the Knex CLI (npm run migrate, migrate:status). Production values come from the
// host's environment. Connects with the migration account (DB_MIGRATION_USER /
// DB_MIGRATION_PASSWORD) when set, otherwise with DB_USER / DB_PASSWORD.
const { loadEnv, loadLocalEnvFile } = require('./src/config/env');
const { buildMigrationKnexConfig } = require('./src/config/database');
const { assertKnexCliAllowed, requireExplicitNodeEnv } = require('./src/db/rollback');

loadLocalEnvFile();
// Migration commands never fall back to the default NODE_ENV: it must be set explicitly.
requireExplicitNodeEnv(process.env);
const env = loadEnv();
// Raw `knex migrate:rollback` / `migrate:down` are refused on protected databases
// (production, TLS or non-local host): use the guarded `npm run migrate:rollback` instead.
assertKnexCliAllowed(process.argv, env);

module.exports = buildMigrationKnexConfig(env);
