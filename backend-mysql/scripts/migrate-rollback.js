'use strict';

/**
 * npm run migrate:rollback [-- --confirm-production-rollback=<database name>]
 * Rolls back ONE batch with the guards described in src/db/rollback.js. Requires an explicit
 * NODE_ENV. Connects with the migration account (DB_MIGRATION_USER) when configured.
 * Errors are reported by code only (no messages, stacks or credentials).
 */
const knexFactory = require('knex');
const { loadEnv, loadLocalEnvFile } = require('../src/config/env');
const { buildMigrationKnexConfig } = require('../src/config/database');
const { rollbackCommand, runCli } = require('../src/db/rollback');

runCli({
  command: () =>
    rollbackCommand({
      argv: process.argv.slice(2),
      loadLocalEnvFile: () => loadLocalEnvFile(),
      loadEnv,
      createKnexFor: (env) => knexFactory(buildMigrationKnexConfig(env)),
    }),
});
