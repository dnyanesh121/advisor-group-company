'use strict';

/**
 * R1 + R2 of docs/database/DATABASE-DESIGN.md. Additive and data-preserving; the earlier
 * migrations are left unchanged.
 *
 * R1  enquiries.email and enquiries.message become NOT NULL. The API has required both since
 *     Phase 8. NOT NULL is used, not a CHECK constraint, because TiDB ignores CHECK constraints
 *     while tidb_enable_check_constraint is OFF (the production setting); NOT NULL is enforced
 *     by MySQL 8 and TiDB alike. Types, sizes and collations stay exactly as before.
 * R2  Two audit_logs indexes for the two list queries of src/modules/audit/repository.js:
 *       ix_audit_created         (created_at, id)          ORDER BY created_at DESC, id DESC
 *       ix_audit_action_created  (action, created_at, id)  WHERE action = ? ORDER BY ...
 *     `id` is listed explicitly so each index matches the full ORDER BY, which makes the order
 *     deterministic for equal timestamps on both engines and lets LIMIT stop early, without a
 *     sort. Both are ascending: the engines read them backwards for DESC (TiDB ignores DESC
 *     in index definitions).
 *
 * up():   refuses to change anything while a row holds NULL in email or message, so no record
 *         is ever rewritten or rejected silently. Blank but non-NULL values are allowed by
 *         NOT NULL and are kept as they are.
 * down(): makes both columns nullable again and drops the two indexes. No data is changed.
 *
 * One DDL change per statement (TiDB before v6.2 rejects several changes in one ALTER), and
 * each step is skipped when already in place: DDL is not transactional on MySQL or TiDB, so
 * an interrupted run can simply be run again.
 */

const NULL_CHECK_SQL =
  'SELECT SUM(email IS NULL) AS emailNulls, SUM(message IS NULL) AS messageNulls FROM enquiries';

const COLUMNS = Object.freeze([
  { name: 'email', type: 'VARCHAR(254)' },
  { name: 'message', type: 'TEXT' },
]);

const INDEXES = Object.freeze([
  { name: 'ix_audit_created', columns: 'created_at, id' },
  { name: 'ix_audit_action_created', columns: 'action, created_at, id' },
]);

async function isNullable(knex, table, column) {
  const [rows] = await knex.raw(
    'SELECT IS_NULLABLE AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [table, column],
  );
  return rows[0].n === 'YES';
}

async function hasIndex(knex, table, index) {
  const [rows] = await knex.raw(
    'SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
    [table, index],
  );
  return Number(rows[0].n) > 0;
}

exports.up = async function up(knex) {
  const [[nulls]] = await knex.raw(NULL_CHECK_SQL);
  const emailNulls = Number(nulls.emailNulls || 0);
  const messageNulls = Number(nulls.messageNulls || 0);
  if (emailNulls > 0 || messageNulls > 0) {
    throw new Error(
      `Refusing to make enquiries.email and enquiries.message NOT NULL: ${emailNulls} row(s) have no email and ${messageNulls} row(s) have no message. Nothing was changed.`,
    );
  }

  for (const { name, type } of COLUMNS) {
    if (await isNullable(knex, 'enquiries', name)) {
      await knex.raw(`ALTER TABLE enquiries MODIFY COLUMN ${name} ${type} NOT NULL`);
    }
  }
  for (const { name, columns } of INDEXES) {
    if (!(await hasIndex(knex, 'audit_logs', name))) {
      await knex.raw(`ALTER TABLE audit_logs ADD INDEX ${name} (${columns})`);
    }
  }
};

exports.down = async function down(knex) {
  for (const { name } of [...INDEXES].reverse()) {
    if (await hasIndex(knex, 'audit_logs', name)) {
      await knex.raw(`ALTER TABLE audit_logs DROP INDEX ${name}`);
    }
  }
  for (const { name, type } of [...COLUMNS].reverse()) {
    if (!(await isNullable(knex, 'enquiries', name))) {
      await knex.raw(`ALTER TABLE enquiries MODIFY COLUMN ${name} ${type} NULL`);
    }
  }
};

exports.NULL_CHECK_SQL = NULL_CHECK_SQL;
exports.COLUMNS = COLUMNS;
exports.INDEXES = INDEXES;
