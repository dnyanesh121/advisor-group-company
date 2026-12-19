'use strict';

const { AppError } = require('./errors');

/**
 * Upper bound for one unit of database work: obtaining a pooled connection plus every query of
 * a request's transaction (or a single pool.query). Finding B4: without it, a database that
 * stops answering (network black hole, failover, paused instance) kept requests waiting until
 * it came back, and a delayed enquiry INSERT could still commit after the visitor had already
 * been shown an error by the proxy (nginx proxy_read_timeout 60 s), so they resubmitted.
 *
 * 8 s stays below the website's 15 s request timeout and nginx's 60 s, so the visitor always
 * gets this API's own controlled answer.
 */
const DB_DEADLINE_MS = 8000;

/** mysql2 errors that mean "the database could not be reached or the connection broke". */
const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_SEQUENCE_TIMEOUT',
  'ER_CON_COUNT_ERROR',
]);

function databaseUnavailable(cause) {
  const err = new AppError(503, 'DB_UNAVAILABLE', 'Service temporarily unavailable. Please try again shortly.');
  err.cause = cause;
  return err;
}

function isUnavailable(err) {
  return Boolean(err) && !(err instanceof AppError) && (err.fatal === true || UNAVAILABLE_CODES.has(err.code));
}

/**
 * Runs fn(conn) on a dedicated pooled connection within a deadline.
 *
 * On timeout the connection is DESTROYED (not released): its socket closes, so the server
 * rolls back any transaction that was not committed, and the pool never hands out a connection
 * with a command still pending. The caller gets 503 DB_UNAVAILABLE at once. A connection that
 * arrives after the deadline is returned to the pool unused, and work that is still running
 * cannot start a new command on the destroyed connection.
 *
 * Only a COMMIT already sent when the deadline expires has an unknown outcome; for enquiries
 * that case is covered by the duplicate check in submitEnquiry (an identical resubmission
 * returns the enquiry that was saved instead of creating a second one).
 */
async function withConnection(pool, fn, { deadlineMs = pool.dbDeadlineMs || DB_DEADLINE_MS } = {}) {
  let conn = null;
  let timedOut = false;
  let timer;

  const work = (async () => {
    const c = await pool.getConnection();
    if (timedOut) {
      c.release();
      return undefined;
    }
    conn = c;
    try {
      return await fn(c);
    } finally {
      if (!timedOut) c.release();
    }
  })();

  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      if (conn) conn.destroy();
      reject(databaseUnavailable(Object.assign(new Error('database deadline exceeded'), { code: 'DB_DEADLINE' })));
    }, deadlineMs);
  });
  // After a timeout `work` may still reject (destroyed connection); that outcome is ignored.
  work.catch(() => {});

  try {
    return await Promise.race([work, deadline]);
  } catch (err) {
    if (isUnavailable(err)) throw databaseUnavailable(err);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Runs fn inside a transaction on a dedicated connection; rolls back on any error. Deadline as withConnection. */
async function withTransaction(pool, fn, options) {
  return withConnection(
    pool,
    async (conn) => {
      await conn.beginTransaction();
      try {
        const result = await fn(conn);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      }
    },
    options,
  );
}

/** Escape LIKE wildcards so user search text is matched literally. */
function escapeLike(value) {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * MySQL boolean expressions are BIGINT, which this pool returns as strings ('0'/'1')
 * because bigNumberStrings is on. '0' is truthy in JavaScript, so always use flag().
 */
function flag(value) {
  return Number(value) === 1;
}

module.exports = { withConnection, withTransaction, escapeLike, flag, databaseUnavailable, DB_DEADLINE_MS };
