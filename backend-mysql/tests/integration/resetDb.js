'use strict';

/**
 * Resets the disposable test database: drops every table, then runs all migrations.
 * Guarded twice: setupEnv.js and here both require a DB_NAME ending in "_test".
 */
async function resetTestDatabase(knex, dbName) {
  if (!/_test$/.test(dbName)) throw new Error('Refusing to reset a non-test database');
  const [rows] = await knex.raw('SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', [dbName]);
  await knex.raw('SET FOREIGN_KEY_CHECKS = 0');
  for (const { t } of rows) await knex.raw('DROP TABLE IF EXISTS ??', [t]);
  await knex.raw('SET FOREIGN_KEY_CHECKS = 1');
  await knex.migrate.latest();
}

module.exports = { resetTestDatabase };
