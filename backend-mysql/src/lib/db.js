'use strict';

/** Runs fn inside a transaction on a dedicated connection; rolls back on any error. */
async function withTransaction(pool, fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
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

module.exports = { withTransaction, escapeLike, flag };
