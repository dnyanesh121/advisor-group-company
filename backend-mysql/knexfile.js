'use strict';

// Used by the Knex CLI (npm run migrate). Production values come from the host's environment.
const { loadEnv, loadLocalEnvFile } = require('./src/config/env');
const { buildKnexConfig } = require('./src/config/database');

loadLocalEnvFile();

module.exports = buildKnexConfig(loadEnv());
