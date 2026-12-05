'use strict';

const fs = require('node:fs');
const { once } = require('node:events');
const { parseArgs } = require('node:util');
const { loadEnv, loadLocalEnvFile } = require('../config/env');
const { createPool } = require('../config/database');
const { BATCH_SIZE } = require('./constants');
const { MigrationError } = require('./errors');
const { createSyntheticSource, generateSyntheticRecords } = require('./source');
const { runMigration, loadReference } = require('./migrate');
const { parseDecisions } = require('./decisions');
const { exportEnquiriesSince } = require('./exportSince');
const { measureFieldLengths, TEXT_FIELDS } = require('./measure');

const USAGE = {
  migrate:
    'migrate-from-mongo --source synthetic [--count N] [--seed N] [--since ISO] [--write] [--decisions FILE] [--report FILE] [--batch-size N]',
  'export-since': 'export-enquiries-since --since ISO --out FILE',
  measure: 'measure-field-lengths --source synthetic [--count N] [--seed N] [--since ISO] [--candidate field=N ...]',
};

/** ISO 8601 with an explicit zone only (Z or ±hh:mm), so a watermark is never ambiguous. */
function parseSince(value) {
  if (value === undefined) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new MigrationError('INVALID_SINCE', '--since must be an ISO 8601 date-time with a zone, e.g. 2026-12-05T10:00:00Z');
  }
  return new Date(value);
}

function parseInteger(name, value, { min, max, fallback }) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max) throw new MigrationError('INVALID_ARGUMENT', `--${name} must be an integer ${min}–${max}`);
  return n;
}

/**
 * Phase 5A supports only the synthetic source. The MongoDB adapter is Phase 5B (docs/MIGRATION.md)
 * and is deliberately not implemented: this tooling cannot connect to MongoDB.
 */
function createSource(values) {
  if (values.source === 'mongo') {
    throw new MigrationError('SOURCE_NOT_AVAILABLE', 'The MongoDB source adapter is not implemented (Phase 5B, needs S1, E8 and authorization)');
  }
  if (values.source !== 'synthetic') throw new MigrationError('INVALID_ARGUMENT', '--source must be "synthetic"');
  const count = parseInteger('count', values.count, { min: 0, max: 1_000_000, fallback: 1000 });
  const seed = parseInteger('seed', values.seed, { min: 0, max: 2 ** 31 - 1, fallback: 1 });
  return createSyntheticSource(generateSyntheticRecords({ count, seed }));
}

/** Synthetic records must never be written to, or compared with, anything but a disposable test database. */
function assertDisposableDatabase(env) {
  if (!/_test$/.test(env.DB_NAME)) {
    throw new MigrationError('NOT_A_TEST_DATABASE', 'The synthetic source may only be used with a database whose name ends in "_test"');
  }
}

/** Creates a new file readable by the owner only; refuses to overwrite. */
function createPrivateFile(path) {
  return fs.createWriteStream(path, { flags: 'wx', mode: 0o600 });
}

async function writeJsonFile(path, data) {
  const out = createPrivateFile(path);
  out.end(`${JSON.stringify(data, null, 2)}\n`);
  await once(out, 'finish');
}

async function migrateCommand(argv, ctx) {
  const { values } = parseArgs({
    args: argv,
    options: {
      source: { type: 'string' },
      count: { type: 'string' },
      seed: { type: 'string' },
      since: { type: 'string' },
      write: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      decisions: { type: 'string' },
      report: { type: 'string' },
      'batch-size': { type: 'string' },
    },
    strict: true,
  });
  if (values.write && values['dry-run']) throw new MigrationError('INVALID_ARGUMENT', 'Use either --write or --dry-run');
  const since = parseSince(values.since);
  const batchSize = parseInteger('batch-size', values['batch-size'], { min: 1, max: BATCH_SIZE, fallback: BATCH_SIZE });
  if (values.report && fs.existsSync(values.report)) throw new MigrationError('INVALID_ARGUMENT', '--report file already exists');
  const source = createSource(values);
  const env = ctx.env();
  assertDisposableDatabase(env);
  return ctx.withPool(env, async (pool) => {
    let decisions = new Map();
    if (values.decisions) {
      let raw;
      try {
        raw = JSON.parse(fs.readFileSync(values.decisions, 'utf8'));
      } catch {
        throw new MigrationError('INVALID_DECISIONS', 'Decisions file could not be read as JSON');
      }
      decisions = parseDecisions(raw, (await loadReference(pool)).businesses);
    }
    const report = await runMigration({ pool, source, since, dryRun: !values.write, decisions, batchSize });
    if (values.report) await writeJsonFile(values.report, report);
    ctx.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.status === 'ready' || report.status === 'completed' ? 0 : 2;
  });
}

async function exportSinceCommand(argv, ctx) {
  const { values } = parseArgs({ args: argv, options: { since: { type: 'string' }, out: { type: 'string' } }, strict: true });
  if (!values.since || !values.out) throw new MigrationError('INVALID_ARGUMENT', '--since and --out are required');
  const since = parseSince(values.since);
  const env = ctx.env();
  return ctx.withPool(env, async (pool) => {
    const out = createPrivateFile(values.out);
    try {
      await once(out, 'open');
      const result = await exportEnquiriesSince(pool, { since, out });
      out.end();
      await once(out, 'finish');
      ctx.stdout.write(`${JSON.stringify({ tool: 'export-enquiries-since', file: values.out, ...result })}\n`);
      return 0;
    } catch (err) {
      out.destroy();
      // Never leave a partial PII file behind; never delete a file this run did not create.
      if (err.code !== 'EEXIST') fs.rmSync(values.out, { force: true });
      throw err;
    }
  });
}

async function measureCommand(argv, ctx) {
  const { values } = parseArgs({
    args: argv,
    options: {
      source: { type: 'string' },
      count: { type: 'string' },
      seed: { type: 'string' },
      since: { type: 'string' },
      candidate: { type: 'string', multiple: true, default: [] },
    },
    strict: true,
  });
  const since = parseSince(values.since);
  const candidates = {};
  for (const c of values.candidate) {
    const m = /^([a-z]+)=(\d{1,6})$/.exec(c);
    if (!m || !TEXT_FIELDS.includes(m[1])) throw new MigrationError('INVALID_ARGUMENT', `--candidate must be field=N with field one of ${TEXT_FIELDS.join(', ')}`);
    (candidates[m[1]] ||= []).push(Number(m[2]));
  }
  const result = await measureFieldLengths(createSource(values), { since, candidates });
  ctx.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

const COMMANDS = { migrate: migrateCommand, 'export-since': exportSinceCommand, measure: measureCommand };

const defaultContext = () => ({
  stdout: process.stdout,
  stderr: process.stderr,
  env: () => {
    loadLocalEnvFile();
    return loadEnv();
  },
  withPool: async (env, fn) => {
    const pool = createPool(env);
    try {
      return await fn(pool);
    } finally {
      await pool.end();
    }
  },
});

/**
 * Runs one command and returns the exit code: 0 success, 2 blocked / not reconciled, 1 error.
 * Errors are printed as code + our own message only (never driver messages, which can quote values).
 */
async function run(command, argv, overrides = {}) {
  const ctx = { ...defaultContext(), ...overrides };
  try {
    return await COMMANDS[command](argv, ctx);
  } catch (err) {
    if (err instanceof MigrationError) {
      ctx.stderr.write(`${err.code}: ${err.message}\n${err.code === 'INVALID_ARGUMENT' ? `usage: ${USAGE[command]}\n` : ''}`);
    } else if (err && err.code && String(err.code).startsWith('ERR_PARSE_ARGS')) {
      ctx.stderr.write(`INVALID_ARGUMENT: unknown or malformed option\nusage: ${USAGE[command]}\n`);
    } else {
      ctx.stderr.write(`ERROR: ${(err && err.code) || 'unexpected failure'}\n`);
    }
    return 1;
  }
}

module.exports = { run, parseSince, USAGE };
