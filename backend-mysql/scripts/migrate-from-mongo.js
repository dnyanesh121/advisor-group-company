'use strict';

/**
 * Legacy MongoDB → MySQL enquiry load (design §10.4). Phase 5A: synthetic source only; dry run unless --write.
 * See docs/MIGRATION.md.
 */
const { run } = require('../src/migration/cli');

run('migrate', process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
