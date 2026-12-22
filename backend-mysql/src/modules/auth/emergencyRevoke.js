'use strict';

/**
 * Emergency revocation of ALL admin sessions (decision AWS-13, known issue I12).
 *
 *   npm run sessions:revoke-all                                         → dry run: counts only
 *   npm run sessions:revoke-all -- --confirm-revoke-all-sessions=<DB_NAME>  → ends every session
 *
 * The confirmed run ends every session that is not yet revoked, in one transaction, and writes one
 * audit row (`auth.sessions_revoked_all`, counts only). Every request loads its session from the
 * database (middlewares/session.js), so each admin is signed out on their next request and must
 * log in again. Accounts, passwords, roles and enquiries are not changed. A wrong or empty
 * confirmation is refused before any database connection is opened. Output contains counts only:
 * never e-mail addresses, session ids, IP addresses or credentials.
 */
const { withTransaction } = require('../../lib/db');
const { recordAudit } = require('../audit/repository');

const CONFIRM_FLAG = '--confirm-revoke-all-sessions';
const AUDIT_ACTION = 'auth.sessions_revoked_all';
const EXIT = Object.freeze({ OK: 0, ERROR: 1, REFUSED: 2 });

function errorLabel(err) {
  return (err && err.code) || (err && err.name) || 'error';
}

/** The confirmation value: null when the flag is absent, '' when it has no value. */
function confirmationFrom(argv) {
  const prefix = `${CONFIRM_FLAG}=`;
  const arg = argv.find((a) => a === CONFIRM_FLAG || a.startsWith(prefix));
  if (arg === undefined) return null;
  return arg === CONFIRM_FLAG ? '' : arg.slice(prefix.length);
}

async function countUnrevoked(db) {
  const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM admin_sessions WHERE revoked_at IS NULL');
  return Number(n);
}

/** Ends every session that is not yet revoked; already revoked rows keep their original time. */
async function revokeAllSessions(conn) {
  const [result] = await conn.query('UPDATE admin_sessions SET revoked_at = NOW(3) WHERE revoked_at IS NULL');
  return result.affectedRows;
}

/**
 * Dry run without the flag; revocation only when the flag names the configured database.
 * `createPool` is called only after the confirmation check.
 */
async function runRevokeAll({ env, argv, createPool, log }) {
  const confirmation = confirmationFrom(argv);
  if (confirmation !== null && confirmation !== env.DB_NAME) {
    log.error(`Refused: ${CONFIRM_FLAG} must name the configured database (DB_NAME). Nothing was changed.`);
    return EXIT.REFUSED;
  }
  const pool = createPool();
  if (confirmation === null) {
    const open = await countUnrevoked(pool);
    log.log(`Dry run: ${open} admin session(s) not revoked. Nothing was changed.`);
    log.log(`To end all of them: npm run sessions:revoke-all -- ${CONFIRM_FLAG}=<database name>`);
    return EXIT.OK;
  }
  const revoked = await withTransaction(pool, async (conn) => {
    const n = await revokeAllSessions(conn);
    await recordAudit(conn, { action: AUDIT_ACTION, entityType: 'admin_session', changes: { revoked: n } });
    return n;
  });
  log.log(`Ended ${revoked} admin session(s). Every admin must log in again.`);
  return EXIT.OK;
}

/** The whole npm script. Never throws; resolves with the exit code and always closes the pool. */
async function revokeAllCommand({ argv, loadLocalEnvFile, loadEnv, createPool, log }) {
  let pool = null;
  try {
    loadLocalEnvFile();
    let env;
    try {
      env = loadEnv();
    } catch (err) {
      log.error(err.message); // lists variable names only
      return EXIT.ERROR;
    }
    return await runRevokeAll({ env, argv, createPool: () => (pool = createPool(env)), log });
  } catch (err) {
    log.error(`Session revocation failed: ${errorLabel(err)}. Run the dry run to see the current state.`);
    return EXIT.ERROR;
  } finally {
    if (pool) await pool.end();
  }
}

module.exports = { CONFIRM_FLAG, AUDIT_ACTION, EXIT, confirmationFrom, countUnrevoked, revokeAllSessions, runRevokeAll, revokeAllCommand };
