'use strict';

/**
 * npm run sessions:revoke-all [-- --confirm-revoke-all-sessions=<database name>]
 * Emergency revocation of every admin session (decision AWS-13). Without the flag it is a dry
 * run that only counts. See src/modules/auth/emergencyRevoke.js for the guards.
 */
const { loadEnv, loadLocalEnvFile } = require('../src/config/env');
const { createPool } = require('../src/config/database');
const { revokeAllCommand } = require('../src/modules/auth/emergencyRevoke');

revokeAllCommand({
  argv: process.argv.slice(2),
  loadLocalEnvFile: () => loadLocalEnvFile(),
  loadEnv: () => loadEnv(),
  createPool,
  log: console,
}).then((code) => {
  process.exitCode = code;
});
