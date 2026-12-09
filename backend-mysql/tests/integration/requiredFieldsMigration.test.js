'use strict';

/**
 * Migration 20261207000001 (R1 + R2 of docs/database/DATABASE-DESIGN.md) against the disposable
 * test database (DB_NAME must end in _test; see setupEnv.js): resulting schema, query plans,
 * data preservation, the NULL guard, re-runnability and rollback.
 */
const knexFactory = require('knex');
const { randomUUID } = require('node:crypto');
const { loadEnv } = require('../../src/config/env');
const { buildKnexConfig, buildMigrationKnexConfig, createPool } = require('../../src/config/database');
const { runRollback, CONFIRM_FLAG, EXIT } = require('../../src/db/rollback');
const { listAudit } = require('../../src/modules/audit/repository');
const { resetTestDatabase } = require('./resetDb');

const NAME = '20261207000001_enquiry_required_fields_audit_indexes.js';
const ACTIONS = ['auth.login', 'enquiry.updated', 'enquiry.exported', 'user.created', 'business.updated'];
const AUDIT_ROWS = 30_000;
const env = loadEnv();
const silent = { log: () => {}, error: () => {} };
let knex;
let pool;

// The two list queries exactly as src/modules/audit/repository.js builds them.
const LIST_SQL = `SELECT a.id, a.action, a.entity_type, a.entity_id, a.changes, a.request_id, a.created_at,
            u.public_id AS admin_public_id, u.full_name AS admin_name
     FROM audit_logs a LEFT JOIN admin_users u ON u.id = a.admin_id
      ORDER BY a.created_at DESC, a.id DESC LIMIT 50 OFFSET 0`;
const BY_ACTION_SQL = `SELECT a.id, a.action, a.entity_type, a.entity_id, a.changes, a.request_id, a.created_at,
            u.public_id AS admin_public_id, u.full_name AS admin_name
     FROM audit_logs a LEFT JOIN admin_users u ON u.id = a.admin_id
     WHERE a.action = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 50 OFFSET 0`;

async function column(name) {
  const [[row]] = await pool.query(
    `SELECT COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLLATION_NAME AS collation, COLUMN_DEFAULT AS dflt
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'enquiries' AND COLUMN_NAME = ?`,
    [name],
  );
  return row;
}

/** { indexName: 'col1,col2' } for audit_logs, columns in index order. */
async function auditIndexes() {
  const [rows] = await pool.query(
    `SELECT INDEX_NAME AS name, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
     FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_logs'
     GROUP BY INDEX_NAME`,
  );
  return Object.fromEntries(rows.map((r) => [r.name, r.cols]));
}

/** The EXPLAIN row of audit_logs (alias a). */
async function explainAudit(sql, params = []) {
  const [rows] = await pool.query(`EXPLAIN ${sql}`, params);
  const row = rows.find((r) => r.table === 'a');
  return { key: row.key, extra: row.Extra || '' };
}

async function insertEnquiry({ email = 'visitor@example.com', message = 'Please call me back.' } = {}) {
  const [res] = await pool.query(
    'INSERT INTO enquiries (public_id, full_name, mobile, email, message) VALUES (?, ?, ?, ?, ?)',
    [randomUUID(), 'Migration Test', '9123456780', email, message],
  );
  return res.insertId;
}

/** Every enquiry and audit row, as stored. */
async function snapshot() {
  const [enquiries] = await pool.query('SELECT * FROM enquiries ORDER BY id');
  const [audit] = await pool.query('SELECT * FROM audit_logs ORDER BY id');
  return JSON.stringify({ enquiries, audit });
}

async function applied() {
  const [rows] = await knex.raw('SELECT name, batch FROM knex_migrations ORDER BY id');
  return rows.map((r) => `${r.batch}:${r.name}`);
}

beforeAll(async () => {
  knex = knexFactory(buildKnexConfig(env));
  await resetTestDatabase(knex, env.DB_NAME);
  pool = createPool(env);

  // A realistic volume for the optimizer checks: 10 admins and AUDIT_ROWS audit rows over five
  // actions, three rows per timestamp (ties are broken by id). With only a few thousand rows
  // MySQL rightly prefers a full scan plus sort, so the plan checks need a grown log.
  const admins = [];
  for (let i = 0; i < 10; i += 1) admins.push([randomUUID(), `auditor${i}@test.local`, `Auditor ${i}`, 'not-a-real-hash', 2]);
  await pool.query('INSERT INTO admin_users (public_id, email, full_name, password_hash, role_id) VALUES ?', [admins]);
  const [[{ firstAdmin }]] = await pool.query('SELECT MIN(id) AS firstAdmin FROM admin_users');
  for (let start = 0; start < AUDIT_ROWS; start += 5000) {
    const values = [];
    for (let i = start; i < start + 5000; i += 1) {
      const ts = new Date(Date.UTC(2026, 11, 1, 0, 0, Math.floor(i / 3)));
      values.push([i % 2 ? firstAdmin : null, ACTIONS[i % ACTIONS.length], 'enquiry', String(i), ts]);
    }
    await pool.query('INSERT INTO audit_logs (admin_id, action, entity_type, entity_id, created_at) VALUES ?', [values]);
  }
  await pool.query('ANALYZE TABLE audit_logs, admin_users');
  await insertEnquiry();
  await insertEnquiry({ email: 'second@example.com', message: 'नमस्कार 🙏 second' });
});

afterAll(async () => {
  await resetTestDatabase(knex, env.DB_NAME); // leave the test database fully migrated
  if (pool) await pool.end();
  if (knex) await knex.destroy();
});

describe('R1: enquiries.email and enquiries.message are NOT NULL', () => {
  test('both columns are NOT NULL with the same type, collation and no default', async () => {
    expect(await column('email')).toEqual({ type: 'varchar(254)', nullable: 'NO', collation: 'utf8mb4_0900_ai_ci', dflt: null });
    expect(await column('message')).toEqual({ type: 'text', nullable: 'NO', collation: 'utf8mb4_0900_ai_ci', dflt: null });
  });

  test('the other optional enquiry columns are unchanged', async () => {
    for (const name of ['subject', 'business_id', 'assigned_admin_id', 'deleted_at']) {
      expect((await column(name)).nullable).toBe('YES');
    }
  });

  test('NULL or missing email/message are rejected by the database', async () => {
    await expect(insertEnquiry({ email: null })).rejects.toMatchObject({ code: 'ER_BAD_NULL_ERROR' });
    await expect(insertEnquiry({ message: null })).rejects.toMatchObject({ code: 'ER_BAD_NULL_ERROR' });
    await expect(
      pool.query("INSERT INTO enquiries (public_id, full_name, mobile, message) VALUES (UUID(), 'No Email', '9123456780', 'x')"),
    ).rejects.toMatchObject({ code: 'ER_NO_DEFAULT_FOR_FIELD' });
    await expect(
      pool.query("INSERT INTO enquiries (public_id, full_name, mobile, email) VALUES (UUID(), 'No Message', '9123456780', 'a@b.co')"),
    ).rejects.toMatchObject({ code: 'ER_NO_DEFAULT_FOR_FIELD' });
  });

  test('blank (non-NULL) values are not blocked by NOT NULL: the API rejects them (documented)', async () => {
    const id = await insertEnquiry({ email: '', message: '   ' });
    await pool.query('DELETE FROM enquiries WHERE id = ?', [id]);
  });
});

describe('R2: audit_logs list indexes', () => {
  test('exact index set and column order', async () => {
    expect(await auditIndexes()).toEqual({
      PRIMARY: 'id',
      ix_audit_entity: 'entity_type,entity_id',
      ix_audit_admin_created: 'admin_id,created_at',
      ix_audit_created: 'created_at,id',
      ix_audit_action_created: 'action,created_at,id',
    });
  });

  test('index column order matches the ORDER BY: each index alone needs no sort', async () => {
    const forced = await explainAudit(LIST_SQL.replace('audit_logs a', 'audit_logs a FORCE INDEX (ix_audit_created)'));
    expect(forced).toEqual({ key: 'ix_audit_created', extra: expect.stringMatching(/Backward index scan/) });
    expect(forced.extra).not.toMatch(/filesort/i);
    const byAction = await explainAudit(BY_ACTION_SQL.replace('audit_logs a', 'audit_logs a FORCE INDEX (ix_audit_action_created)'), ['auth.login']);
    expect(byAction.key).toBe('ix_audit_action_created');
    expect(byAction.extra).not.toMatch(/filesort/i);
  });

  test('unfiltered list reads ix_audit_created in order: no filesort', async () => {
    const plan = await explainAudit(LIST_SQL);
    expect(plan.key).toBe('ix_audit_created');
    expect(plan.extra).not.toMatch(/filesort/i);
  });

  test('list filtered by action reads ix_audit_action_created in order: no filesort', async () => {
    const plan = await explainAudit(BY_ACTION_SQL, ['auth.login']);
    expect(plan.key).toBe('ix_audit_action_created');
    expect(plan.extra).not.toMatch(/filesort/i);
  });

  test('listAudit results are unchanged: newest first, equal timestamps by id descending', async () => {
    const all = await listAudit(pool, { page: 1, limit: 300 });
    expect(all.total).toBe(AUDIT_ROWS);
    const ids = all.items.map((r) => Number(r.id));
    expect(ids).toEqual([...ids].sort((a, b) => b - a)); // seeded so that id order = time order
    const login = await listAudit(pool, { page: 1, limit: 100, action: 'auth.login' });
    expect(login.total).toBe(AUDIT_ROWS / ACTIONS.length);
    expect(login.items.every((r) => r.action === 'auth.login')).toBe(true);
  });
});

describe('rollback and re-apply (development target)', () => {
  test('down restores nullable columns and drops only the two indexes; up re-applies; no row changes', async () => {
    const before = await snapshot();

    await knex.migrate.down({ name: NAME });
    expect((await column('email')).nullable).toBe('YES');
    expect((await column('message')).nullable).toBe('YES');
    expect(await auditIndexes()).toEqual({
      PRIMARY: 'id',
      ix_audit_entity: 'entity_type,entity_id',
      ix_audit_admin_created: 'admin_id,created_at',
    });
    // Without the indexes the same queries need a sort: the plans R2 fixes.
    expect((await explainAudit(LIST_SQL)).extra).toMatch(/filesort/i);
    expect((await explainAudit(BY_ACTION_SQL, ['auth.login'])).extra).toMatch(/filesort/i);
    expect(await snapshot()).toBe(before);

    await knex.migrate.up({ name: NAME });
    expect((await column('email')).nullable).toBe('NO');
    expect((await auditIndexes()).ix_audit_action_created).toBe('action,created_at,id');
    expect(await snapshot()).toBe(before);
  });

  test('up refuses while any row has NULL email or message, and changes nothing', async () => {
    await knex.migrate.down({ name: NAME });
    const noEmail = await insertEnquiry({ email: null });
    const noMessage = await insertEnquiry({ message: null });
    const before = await snapshot();

    await expect(knex.migrate.up({ name: NAME })).rejects.toThrow(
      'Refusing to make enquiries.email and enquiries.message NOT NULL: 1 row(s) have no email and 1 row(s) have no message. Nothing was changed.',
    );
    expect((await column('email')).nullable).toBe('YES');
    expect((await column('message')).nullable).toBe('YES');
    expect(await auditIndexes()).not.toHaveProperty('ix_audit_created');
    expect(await snapshot()).toBe(before);
    expect(await applied()).not.toContain(`1:${NAME}`);

    // Test database only: remove the incomplete rows, then the migration applies.
    await pool.query('DELETE FROM enquiries WHERE id IN (?, ?)', [noEmail, noMessage]);
    await knex.migrate.up({ name: NAME });
    expect((await column('message')).nullable).toBe('NO');
  });

  test('an interrupted up or down can simply be run again (each step is skipped when done)', async () => {
    await knex.migrate.down({ name: NAME });
    // Simulate an up() that stopped after its first column change and first index.
    await pool.query('ALTER TABLE enquiries MODIFY COLUMN email VARCHAR(254) NOT NULL');
    await pool.query('ALTER TABLE audit_logs ADD INDEX ix_audit_created (created_at, id)');
    await knex.migrate.up({ name: NAME });
    expect((await column('message')).nullable).toBe('NO');
    expect(Object.keys(await auditIndexes())).toHaveLength(5);

    // Simulate a down() that stopped after dropping one index and relaxing one column.
    await pool.query('ALTER TABLE audit_logs DROP INDEX ix_audit_action_created');
    await pool.query('ALTER TABLE enquiries MODIFY COLUMN message TEXT NULL');
    await knex.migrate.down({ name: NAME });
    expect((await column('email')).nullable).toBe('YES');
    expect(Object.keys(await auditIndexes())).toHaveLength(3);
    await knex.migrate.up({ name: NAME });
  });
});

describe('guarded rollback on a protected target (as production will run it, in its own batch)', () => {
  const asProduction = { ...env, NODE_ENV: 'production' };
  const createKnex = () => knexFactory(buildMigrationKnexConfig(env));

  test('refused without confirmation; with confirmation only this migration is rolled back; migrate re-applies', async () => {
    await knex.migrate.down({ name: NAME });
    await knex.migrate.latest(); // this migration alone in batch 2, as on the live database
    expect((await applied()).at(-1)).toBe(`2:${NAME}`);
    const before = await snapshot();

    expect(await runRollback({ env: asProduction, argv: [], createKnex, log: silent })).toBe(EXIT.REFUSED);
    expect((await column('email')).nullable).toBe('NO');

    const code = await runRollback({ env: asProduction, argv: [`${CONFIRM_FLAG}=${env.DB_NAME}`], createKnex, log: silent });
    expect(code).toBe(EXIT.OK);
    expect((await applied()).every((m) => m.startsWith('1:'))).toBe(true);
    expect((await column('email')).nullable).toBe('YES');
    expect(await snapshot()).toBe(before);

    await knex.migrate.latest();
    expect((await column('email')).nullable).toBe('NO');
    expect(await snapshot()).toBe(before);
  });
});
