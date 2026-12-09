'use strict';

/**
 * Guarded migration rollback (npm run migrate:rollback).
 *
 * - Rolls back exactly ONE batch: the most recent one, newest migration first. Never "--all".
 * - Migration commands require NODE_ENV to be set explicitly to development, test or
 *   production (requireExplicitNodeEnv). A missing or ambiguous NODE_ENV is refused, so a shell
 *   that forgot to export it can never fall back to the unprotected development behaviour.
 * - A PROTECTED target is any of: NODE_ENV=production, DB_SSL=true, or a DB_HOST that is not a
 *   loopback literal (localhost, 127.x.x.x, ::1). Database names play no part.
 * - Unprotected (local, non-TLS, non-production) targets: rollback runs without confirmation.
 * - Protected targets: refused unless the command carries
 *     --confirm-production-rollback=<DB_NAME>
 *   with the exact name of the database being changed. The check happens before any database
 *   connection is made.
 * - On a protected target the initial schema migration can never be rolled back (its down()
 *   drops every table), even with confirmation: the whole batch is refused.
 * - The raw Knex CLI commands migrate:rollback and migrate:down are refused on protected targets
 *   by knexfile.js (assertKnexCliAllowed), so this guard cannot be bypassed by calling Knex.
 *
 * Exit codes: 0 rolled back or nothing to do, 2 refused, 1 error. Errors are reported by code
 * only: never messages, stack traces, credentials or connection details.
 */

const INITIAL_SCHEMA_MIGRATION = '20261205000001_initial_schema.js';
const CONFIRM_FLAG = '--confirm-production-rollback';
const BLOCKED_CLI_COMMANDS = ['migrate:rollback', 'migrate:down'];
const NODE_ENVS = ['development', 'test', 'production'];
const EXIT = Object.freeze({ OK: 0, ERROR: 1, REFUSED: 2 });

/** Loopback literals only. Any hostname other than "localhost" counts as non-local. */
function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return h === 'localhost' || h === '::1' || h === '[::1]' || /^127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(h);
}

/** Why a target is protected (empty = unprotected local target). */
function protectionReasons(env) {
  const reasons = [];
  if (env.NODE_ENV === 'production') reasons.push('NODE_ENV=production');
  if (env.DB_SSL) reasons.push('DB_SSL=true');
  if (!isLoopbackHost(env.DB_HOST)) reasons.push('DB_HOST is not a local loopback address');
  return reasons;
}

function isProtectedTarget(env) {
  return protectionReasons(env).length > 0;
}

/**
 * Migration commands refuse a missing or ambiguous NODE_ENV (checked on the raw environment,
 * before the API's default of "development" could apply). Throws with a safe message.
 */
function requireExplicitNodeEnv(source = process.env) {
  if (!NODE_ENVS.includes(source.NODE_ENV)) {
    throw new Error('Migration commands require NODE_ENV to be set explicitly to development, test or production.');
  }
}

/** The value of --confirm-production-rollback=<value>, or null. */
function confirmationFrom(argv) {
  const prefix = `${CONFIRM_FLAG}=`;
  const arg = argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
}

/** Step 1, before connecting: may a rollback be attempted at all? */
function checkConfirmation(env, argv) {
  const reasons = protectionReasons(env);
  if (reasons.length === 0) return { allowed: true };
  const confirmation = confirmationFrom(argv);
  if (confirmation === null) {
    return {
      allowed: false,
      reason: `Rollback is disabled on a protected database (${reasons.join(', ')}). To proceed deliberately, run: npm run migrate:rollback -- ${CONFIRM_FLAG}=<database name>`,
    };
  }
  if (confirmation !== env.DB_NAME) {
    return { allowed: false, reason: 'The confirmation does not match the configured database name. Nothing was changed.' };
  }
  return { allowed: true };
}

/** Step 2, after reading the last batch: may this batch be rolled back? */
function checkBatch(env, migrations) {
  if (isProtectedTarget(env) && migrations.includes(INITIAL_SCHEMA_MIGRATION)) {
    return {
      allowed: false,
      reason: `The last batch contains ${INITIAL_SCHEMA_MIGRATION}, which drops every table. It can never be rolled back on a protected database: fix forward or restore from a backup.`,
    };
  }
  return { allowed: true };
}

/** The migrations of the most recent batch, newest first. Empty when nothing has run. */
async function lastBatch(knex, tableName) {
  if (!(await knex.schema.hasTable(tableName))) return { batch: null, migrations: [] };
  const [rows] = await knex.raw('SELECT name, batch FROM ?? WHERE batch = (SELECT MAX(batch) FROM ??) ORDER BY id DESC', [
    tableName,
    tableName,
  ]);
  return { batch: rows.length ? Number(rows[0].batch) : null, migrations: rows.map((r) => r.name) };
}

/** A safe one-word description of an error: its code, else its class, never its message. */
function errorLabel(err) {
  return (err && err.code) || (err && err.name) || 'error';
}

/**
 * Runs the guarded rollback. `createKnex` is called only after the confirmation check, so a
 * refused rollback never opens a database connection.
 */
async function runRollback({ env, argv = [], createKnex, tableName = 'knex_migrations', log = console }) {
  const confirmation = checkConfirmation(env, argv);
  if (!confirmation.allowed) {
    log.error(`Refused: ${confirmation.reason}`);
    return EXIT.REFUSED;
  }
  let knex;
  try {
    knex = createKnex();
    const { batch, migrations } = await lastBatch(knex, tableName);
    if (migrations.length === 0) {
      log.log('Nothing to roll back: no migrations have been run.');
      return EXIT.OK;
    }
    const decision = checkBatch(env, migrations);
    if (!decision.allowed) {
      log.error(`Refused: ${decision.reason}`);
      return EXIT.REFUSED;
    }
    // Exactly the migrations read above, by name, newest first: never a different batch.
    for (const name of migrations) {
      await knex.migrate.down({ name });
      log.log(`Rolled back ${name} (batch ${batch})`);
    }
    log.log(`Done: batch ${batch} rolled back (${migrations.length} migration(s)).`);
    return EXIT.OK;
  } catch (err) {
    log.error(`Rollback failed: ${errorLabel(err)}`);
    return EXIT.ERROR;
  } finally {
    if (knex) await knex.destroy().catch(() => {});
  }
}

/**
 * The whole `npm run migrate:rollback` command. Never throws; resolves with the exit code.
 * Order: local .env (outside production) → explicit NODE_ENV → configuration → guarded rollback.
 */
async function rollbackCommand({ argv, source = process.env, loadLocalEnvFile, loadEnv, createKnexFor, log = console }) {
  try {
    loadLocalEnvFile();
    try {
      requireExplicitNodeEnv(source);
    } catch (err) {
      log.error(`Refused: ${err.message}`);
      return EXIT.REFUSED;
    }
    let env;
    try {
      env = loadEnv(source);
    } catch (err) {
      log.error(err.message); // lists variable names only
      return EXIT.ERROR;
    }
    return await runRollback({ env, argv, createKnex: () => createKnexFor(env), log });
  } catch (err) {
    log.error(`Rollback failed: ${errorLabel(err)}`);
    return EXIT.ERROR;
  }
}

/** Entry point for scripts/migrate-rollback.js: sets the exit code; never prints a stack. */
function runCli({ command, proc = process, log = console }) {
  return Promise.resolve()
    .then(command)
    .then(
      (code) => {
        proc.exitCode = code;
      },
      (err) => {
        log.error(`Rollback failed: ${errorLabel(err)}`);
        proc.exitCode = EXIT.ERROR;
      },
    );
}

/** Used by knexfile.js: no migration command without an explicit NODE_ENV, and no raw Knex
 * rollback on a protected target. */
function assertKnexCliAllowed(argv, env) {
  if (!isProtectedTarget(env)) return;
  const blocked = BLOCKED_CLI_COMMANDS.find((cmd) => argv.includes(cmd));
  if (blocked) {
    throw new Error(`knex ${blocked} is disabled on a protected database (${protectionReasons(env).join(', ')}). Use the guarded command: npm run migrate:rollback`);
  }
}

module.exports = {
  INITIAL_SCHEMA_MIGRATION,
  CONFIRM_FLAG,
  EXIT,
  isLoopbackHost,
  protectionReasons,
  isProtectedTarget,
  requireExplicitNodeEnv,
  confirmationFrom,
  checkConfirmation,
  checkBatch,
  lastBatch,
  runRollback,
  rollbackCommand,
  runCli,
  assertKnexCliAllowed,
};
