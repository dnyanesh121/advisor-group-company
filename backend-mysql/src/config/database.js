'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { withConnection, DB_DEADLINE_MS } = require('../lib/db');

/** Enforced on every connection so MySQL never silently truncates or coerces data (strict SQL mode). */
const SESSION_SQL_MODE = [
  'STRICT_TRANS_TABLES',
  'NO_ZERO_IN_DATE',
  'NO_ZERO_DATE',
  'ERROR_FOR_DIVISION_BY_ZERO',
  'NO_ENGINE_SUBSTITUTION',
  'ONLY_FULL_GROUP_BY',
].join(',');

const SESSION_INIT_SQL = `SET SESSION sql_mode = '${SESSION_SQL_MODE}', time_zone = '+00:00'`;

/** DB_SSL_CA may hold the PEM itself or a path to a PEM file. */
function resolveCa(value, readFile = fs.readFileSync) {
  if (!value) return undefined;
  if (value.trimStart().startsWith('-----BEGIN')) return value;
  return readFile(value, 'utf8');
}

/** Connection options shared by the mysql2/promise pool and Knex. */
function connectionOptions(env, { readFile } = {}) {
  const options = {
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    charset: 'utf8mb4',
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
  };
  if (env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL) {
    // Test databases on localhost/CI without TLS only (validated: never in production).
    options.allowPublicKeyRetrieval = true;
  }
  if (env.DB_SSL) {
    // rejectUnauthorized checks the certificate chain; verifyIdentity makes mysql2 also check
    // that the certificate was issued for DB_HOST (without it mysql2 skips the hostname check).
    // DB_HOST must therefore be the server's DNS name as it appears on its certificate.
    options.ssl = { rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2' };
    const ca = resolveCa(env.DB_SSL_CA, readFile);
    if (ca) options.ssl.ca = ca;
  }
  return options;
}

/** A new connection that cannot be opened within this fails (mysql2's default is 10 s). */
const POOL_CONNECT_TIMEOUT_MS = 5000;

/**
 * Application queries use mysql2/promise. Every pool.query runs within the database deadline
 * (src/lib/db.js, finding B4): a database that stops answering gives a prompt 503 instead of a
 * request that waits until it comes back. Transactions get the same deadline from withTransaction.
 */
function createPool(env, { mysql = require('mysql2/promise'), readFile, deadlineMs = DB_DEADLINE_MS } = {}) {
  const pool = mysql.createPool({
    ...connectionOptions(env, { readFile }),
    connectionLimit: env.DB_POOL_MAX,
    waitForConnections: true,
    enableKeepAlive: true,
    connectTimeout: POOL_CONNECT_TIMEOUT_MS,
  });
  // mysql2 runs commands on a connection in order, so this completes before any app query.
  pool.on('connection', (conn) => {
    conn.query(SESSION_INIT_SQL);
  });
  pool.dbDeadlineMs = deadlineMs;
  pool.query = (...args) => withConnection(pool, (conn) => conn.query(...args));
  return pool;
}

/**
 * The configuration migrations connect with: the optional migration account
 * (DB_MIGRATION_USER / DB_MIGRATION_PASSWORD) when set, otherwise the runtime account.
 * Only knexfile.js and the rollback script use this; the application pool never does.
 */
function migrationEnv(env) {
  if (!env.DB_MIGRATION_USER) return env;
  return { ...env, DB_USER: env.DB_MIGRATION_USER, DB_PASSWORD: env.DB_MIGRATION_PASSWORD };
}

/**
 * Knex's own logger prints full error messages and stack traces (e.g. "Acquire connection
 * error: Error: connect ECONNREFUSED …" followed by frames). For migration commands only the
 * leading label is kept: never the error message, host details, user names or stack frames.
 */
function safeKnexMessage(message) {
  const label = String(message).split('\n')[0].split(':')[0].trim().slice(0, 80);
  return label || 'message';
}

function createSafeKnexLog(write = (line) => console.error(line)) {
  return {
    warn: (m) => write(`knex warning: ${safeKnexMessage(m)}`),
    error: (m) => write(`knex error: ${safeKnexMessage(m)}`),
    deprecate: (m) => write(`knex deprecation: ${safeKnexMessage(m)}`),
    debug: () => {},
  };
}

/** Knex configuration for migrations, connecting with the migration account. */
function buildMigrationKnexConfig(env, opts = {}) {
  const { log, ...rest } = opts;
  return { ...buildKnexConfig(migrationEnv(env), rest), log: log || createSafeKnexLog() };
}

/** Knex is used for schema migrations. */
function buildKnexConfig(env, { readFile } = {}) {
  return {
    client: 'mysql2',
    connection: connectionOptions(env, { readFile }),
    pool: {
      min: 0,
      max: Math.min(env.DB_POOL_MAX, 5),
      afterCreate(conn, done) {
        conn.query(SESSION_INIT_SQL, (err) => done(err, conn));
      },
    },
    migrations: {
      directory: path.join(__dirname, '..', 'db', 'migrations'),
      tableName: 'knex_migrations',
      loadExtensions: ['.js'],
    },
  };
}

module.exports = {
  SESSION_SQL_MODE,
  SESSION_INIT_SQL,
  resolveCa,
  connectionOptions,
  createPool,
  buildKnexConfig,
  migrationEnv,
  buildMigrationKnexConfig,
  safeKnexMessage,
  createSafeKnexLog,
};
