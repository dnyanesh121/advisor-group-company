'use strict';

/**
 * Exact, case-sensitive business lookup (AS4). The caller trims the input first.
 * The binary collation makes 'Insurance' match and 'insurance' / 'INSURANCE' not match.
 */
async function findActiveByExactName(pool, name) {
  const [rows] = await pool.query(
    'SELECT id, slug, name FROM businesses WHERE is_active = TRUE AND name COLLATE utf8mb4_0900_bin = ? LIMIT 1',
    [name],
  );
  return rows[0] || null;
}

async function listActive(pool) {
  const [rows] = await pool.query(
    'SELECT id, slug, name, sort_order FROM businesses WHERE is_active = TRUE ORDER BY sort_order, id',
  );
  return rows;
}

module.exports = { findActiveByExactName, listActive };
