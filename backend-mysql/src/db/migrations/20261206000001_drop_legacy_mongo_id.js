'use strict';

/**
 * Fresh MySQL start (approved): no historical MongoDB enquiries are imported, so the
 * migration-only column enquiries.legacy_mongo_id and its unique key are removed.
 * The original schema migration is left unchanged.
 *
 * up(): refuses to drop the column if any row holds a non-NULL legacy_mongo_id, so nothing
 *       is lost silently; otherwise drops the unique key and the column.
 * down(): restores an empty, nullable CHAR(24) legacy_mongo_id column (after `message`) and
 *         its unique key uk_enquiries_legacy_mongo_id, as the initial schema defined them.
 *         Two statements: TiDB cannot add a column and an index on that new column in one
 *         ALTER TABLE ("column does not exist"); MySQL accepts either form.
 */

exports.up = async function up(knex) {
  const [[{ n }]] = await knex.raw('SELECT COUNT(*) AS n FROM enquiries WHERE legacy_mongo_id IS NOT NULL');
  if (Number(n) > 0) {
    throw new Error('Refusing to drop enquiries.legacy_mongo_id: rows still hold a legacy id');
  }
  await knex.raw('ALTER TABLE enquiries DROP INDEX uk_enquiries_legacy_mongo_id, DROP COLUMN legacy_mongo_id');
};

exports.down = async function down(knex) {
  await knex.raw('ALTER TABLE enquiries ADD COLUMN legacy_mongo_id CHAR(24) NULL AFTER message');
  await knex.raw('ALTER TABLE enquiries ADD UNIQUE KEY uk_enquiries_legacy_mongo_id (legacy_mongo_id)');
};
