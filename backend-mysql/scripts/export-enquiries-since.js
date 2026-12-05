'use strict';

/**
 * Rollback preparation (design §10.3): CSV of enquiries created since --since. Output contains PII.
 * See docs/MIGRATION.md.
 */
const { run } = require('../src/migration/cli');

run('export-since', process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
