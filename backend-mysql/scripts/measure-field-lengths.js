'use strict';

/**
 * Aggregate-only field-length measurement (AS1/E13). Phase 5A: synthetic source only.
 * See docs/MIGRATION.md.
 */
const { run } = require('../src/migration/cli');

run('measure', process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
