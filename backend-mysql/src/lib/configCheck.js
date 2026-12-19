'use strict';

/**
 * Deployment configuration check (npm run check:config). Used on a server before the first
 * start and after every configuration change, for example on the planned EC2 instance.
 *
 * - Validates the environment with the same schema as the API (src/config/env.js).
 * - Prints a summary of NON-SECRET settings only: no passwords, keys, user names or host names.
 * - With --db: connects with the application account, runs SELECT 1 and reports whether the
 *   connection is encrypted (TLS version and cipher). Nothing is written to the database.
 *
 * Never throws; resolves with an exit code: 0 OK, 1 problem found.
 */

const { loadEnv, isPlainHost } = require('../config/env');
const { createPool } = require('../config/database');

const yesNo = (v) => (v ? 'set' : 'not set');

function summary(env) {
  return [
    `NODE_ENV=${env.NODE_ENV}`,
    `PORT=${env.PORT}`,
    `HOST=${env.HOST === undefined ? '(all interfaces)' : env.HOST}`,
    `LOG_LEVEL=${env.LOG_LEVEL}`,
    `TRUST_PROXY=${env.TRUST_PROXY}`,
    `PROXY_DIAGNOSTICS=${env.PROXY_DIAGNOSTICS}`,
    `DB_PORT=${env.DB_PORT}`,
    `DB_NAME=${env.DB_NAME}`,
    `DB_SSL=${env.DB_SSL}`,
    `DB_SSL_CA=${yesNo(env.DB_SSL_CA)}`,
    `DB_POOL_MAX=${env.DB_POOL_MAX}`,
    `DB_MIGRATION_USER/PASSWORD=${yesNo(env.DB_MIGRATION_USER)}`,
    `SESSION_COOKIE_NAME=${env.SESSION_COOKIE_NAME}`,
    `CORS_PUBLIC_ORIGINS=${env.CORS_PUBLIC_ORIGINS.join(',') || '(none)'}`,
    `CORS_ADMIN_ORIGINS=${env.CORS_ADMIN_ORIGINS.join(',') || '(none)'}`,
    `FAST2SMS_API_KEY=${yesNo(env.FAST2SMS_API_KEY)}`,
  ];
}

/** Advice that is not a hard error in the schema but matters for the planned AWS setup. */
function warnings(env) {
  const w = [];
  if (env.NODE_ENV === 'production' && env.TRUST_PROXY === 0) {
    w.push('TRUST_PROXY=0 in production: behind nginx every visitor shares one rate-limit bucket (use 1 with nginx only)');
  }
  if (env.PROXY_DIAGNOSTICS) w.push('PROXY_DIAGNOSTICS=true: temporary measurement feature, keep it off in normal operation');
  if (env.NODE_ENV === 'production' && env.HOST !== undefined && env.HOST !== '127.0.0.1' && env.HOST !== '::1') {
    w.push('HOST is not a loopback address: the API is reachable without nginx (keep HOST unset)');
  }
  // The value is never printed: a URL could contain a user name or password.
  if (!isPlainHost(env.DB_HOST)) {
    w.push('DB_HOST is not a plain host name (for example a URL or a path): the driver expects the host name only, as on its TLS certificate');
  }
  if (env.DB_MIGRATION_USER) w.push('migration credentials are present in this environment: keep them out of the service environment');
  return w;
}

async function checkDatabase(env, { makePool = createPool } = {}) {
  const pool = makePool(env);
  try {
    await pool.query('SELECT 1');
    const [rows] = await pool.query("SHOW SESSION STATUS WHERE Variable_name IN ('Ssl_version', 'Ssl_cipher')");
    const status = Object.fromEntries(rows.map((r) => [r.Variable_name, r.Value]));
    return { ok: true, tlsVersion: status.Ssl_version || '', tlsCipher: status.Ssl_cipher || '' };
  } catch (err) {
    // Code only: driver messages can contain the host name or user name. A database that is
    // unreachable or refuses TLS surfaces as DB_UNAVAILABLE (src/lib/db.js); report the driver's
    // own code (ECONNREFUSED, a certificate error, ...) so the cause stays visible.
    const cause = err && err.code === 'DB_UNAVAILABLE' && err.cause && err.cause.code;
    return { ok: false, code: cause || (err && err.code) || 'UNKNOWN' };
  } finally {
    await pool.end().catch(() => {});
  }
}

async function runConfigCheck({ source = process.env, argv = process.argv, out = console.log, makePool } = {}) {
  let env;
  try {
    env = loadEnv(source);
  } catch (err) {
    out(`FAIL ${err.message}`); // lists variable names only
    return 1;
  }
  out('Configuration is valid. Non-secret settings:');
  for (const line of summary(env)) out(`  ${line}`);
  const w = warnings(env);
  for (const line of w) out(`WARN ${line}`);

  if (!argv.includes('--db')) {
    out('Database not contacted (add --db to test the connection).');
    return 0;
  }
  const db = await checkDatabase(env, { makePool });
  if (!db.ok) {
    out(`FAIL database connection: ${db.code}`);
    return 1;
  }
  if (!db.tlsVersion) {
    out('Database reachable (SELECT 1 OK), connection NOT encrypted');
    return env.NODE_ENV === 'production' ? 1 : 0;
  }
  out(`Database reachable (SELECT 1 OK), TLS ${db.tlsVersion} ${db.tlsCipher}`.trimEnd());
  return 0;
}

module.exports = { runConfigCheck, summary, warnings, checkDatabase };
