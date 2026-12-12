#!/usr/bin/env node
'use strict';

// npm run check:config [-- --db]
// Validates the environment and prints non-secret settings only. Outside production a local
// .env is read first (same rule as the API); in production only the process environment counts.
const { loadLocalEnvFile } = require('../src/config/env');
const { runConfigCheck } = require('../src/lib/configCheck');

loadLocalEnvFile();
runConfigCheck().then((code) => {
  process.exitCode = code;
});
