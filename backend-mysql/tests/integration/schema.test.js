'use strict';

const fs = require('node:fs');
const path = require('node:path');
const knexFactory = require('knex');
const { loadEnv } = require('../../src/config/env');
const { buildKnexConfig, createPool } = require('../../src/config/database');
const { TABLES } = require('../../src/db/migrations/20261205000001_initial_schema');
const { findActiveByExactName, listActive } = require('../../src/modules/businesses/repository');
const { resetTestDatabase } = require('./resetDb');

const env = loadEnv();
let knex;
let pool;

const ER_CHECK_CONSTRAINT_VIOLATED = 'ER_CHECK_CONSTRAINT_VIOLATED';
const uuid = () => require('node:crypto').randomUUID();

async function insertEnquiry(overrides = {}) {
  const row = { public_id: uuid(), full_name: 'Test Person', mobile: '9876543210', email: 'visitor@example.com', message: 'Please call me back.', ...overrides };
  const cols = Object.keys(row);
  const [res] = await pool.query(
    `INSERT INTO enquiries (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    cols.map((c) => row[c]),
  );
  return res.insertId;
}

beforeAll(async () => {
  knex = knexFactory(buildKnexConfig(env));
  await resetTestDatabase(knex, env.DB_NAME);
  pool = createPool(env);
});

afterAll(async () => {
  if (pool) await pool.end();
  if (knex) await knex.destroy();
});

describe('schema (design V3.3 §3.5)', () => {
  test('creates exactly the 13 approved tables, InnoDB + utf8mb4_0900_ai_ci', async () => {
    const [rows] = await pool.query(
      `SELECT TABLE_NAME AS t, ENGINE AS e, TABLE_COLLATION AS c FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME NOT LIKE 'knex\\_%'`,
      [env.DB_NAME],
    );
    expect(rows.map((r) => r.t).sort()).toEqual([...TABLES].sort());
    expect(TABLES).toHaveLength(13);
    for (const r of rows) {
      expect(r.e).toBe('InnoDB');
      expect(r.c).toBe('utf8mb4_0900_ai_ci');
    }
  });

  test('timestamps are DATETIME(3)', async () => {
    const [rows] = await pool.query(
      `SELECT DATETIME_PRECISION AS p FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'enquiries' AND COLUMN_NAME IN ('created_at','updated_at','deleted_at')`,
      [env.DB_NAME],
    );
    expect(rows).toHaveLength(3);
    rows.forEach((r) => expect(r.p).toBe(3));
  });

  test('every pooled connection runs in strict mode and UTC', async () => {
    const [[row]] = await pool.query('SELECT @@SESSION.sql_mode AS m, @@SESSION.time_zone AS tz');
    expect(row.m).toContain('STRICT_TRANS_TABLES');
    expect(row.tz).toBe('+00:00');
  });
});

describe('reference data (design V3.3 §3.6)', () => {
  test('six businesses in order; names equal the frontend form values (AS4, C1)', async () => {
    const rows = await listActive(pool);
    expect(rows.map((r) => r.name)).toEqual([
      'Group of Companies', 'Insurance', 'Mutual Funds', 'Loans', 'Real Estate', 'Web and Digital',
    ]);
    const src = fs.readFileSync(path.resolve(__dirname, '../../../frontend/src/components/Contactus.jsx'), 'utf8');
    const list = src.match(/const INTERESTS = \[([^\]]*)\]/)[1];
    const formValues = [...list.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2]);
    expect(formValues.length).toBeGreaterThan(0);
    const names = rows.map((r) => r.name);
    for (const v of formValues) expect(names).toContain(v);
    expect(names).toContain('Group of Companies');
  });

  test('four statuses (D2)', async () => {
    const [rows] = await pool.query('SELECT id, code, is_terminal FROM enquiry_statuses ORDER BY id');
    expect(rows.map((r) => [r.id, r.code, r.is_terminal])).toEqual([
      [1, 'new', 0], [2, 'in_progress', 0], [3, 'closed', 1], [4, 'spam', 1],
    ]);
  });

  test('role-permission matrix (D1)', async () => {
    const [rows] = await pool.query(
      `SELECT r.code AS role, GROUP_CONCAT(p.code ORDER BY p.id) AS perms
       FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       GROUP BY r.code ORDER BY r.code`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.role, r.perms]))).toEqual({
      admin: 'enquiries.read,enquiries.update,enquiries.export',
      super_admin: 'enquiries.read,enquiries.update,enquiries.delete,enquiries.export,enquiries.classify,users.manage,businesses.manage,audit.read',
      viewer: 'enquiries.read',
    });
  });

  test('interest lookup is exact and case-sensitive (AS4)', async () => {
    expect((await findActiveByExactName(pool, 'Insurance')).slug).toBe('insurance');
    expect((await findActiveByExactName(pool, 'Group of Companies')).slug).toBe('group-of-companies');
    expect(await findActiveByExactName(pool, 'insurance')).toBeNull();
    expect(await findActiveByExactName(pool, 'INSURANCE')).toBeNull();
    expect(await findActiveByExactName(pool, 'Insurance ')).toBeNull(); // the API trims before lookup
  });
});

describe('constraints and data preservation', () => {
  test('valid enquiry gets defaults: status new, Unassigned, not deleted', async () => {
    const id = await insertEnquiry();
    const [[row]] = await pool.query('SELECT status_id, business_id, deleted_at FROM enquiries WHERE id = ?', [id]);
    expect(row).toEqual({ status_id: 1, business_id: null, deleted_at: null });
  });

  test('mobile must be exactly 10 digits', async () => {
    for (const mobile of ['12345', '98765432100', '98765abcde']) {
      await expect(insertEnquiry({ mobile })).rejects.toMatchObject({ code: expect.stringMatching(/ER_CHECK_CONSTRAINT_VIOLATED|ER_DATA_TOO_LONG/) });
    }
  });

  test('blank name rejected', async () => {
    await expect(insertEnquiry({ full_name: '   ' })).rejects.toMatchObject({ code: ER_CHECK_CONSTRAINT_VIOLATED });
  });

  test('oversized values are rejected, never silently truncated (AS1, strict SQL mode)', async () => {
    await expect(insertEnquiry({ full_name: 'x'.repeat(101) })).rejects.toMatchObject({ code: 'ER_DATA_TOO_LONG' });
    await expect(insertEnquiry({ subject: 'y'.repeat(151) })).rejects.toMatchObject({ code: 'ER_DATA_TOO_LONG' });
  });

  test('unknown business rejected by foreign key', async () => {
    await expect(insertEnquiry({ business_id: 999 })).rejects.toMatchObject({ code: 'ER_NO_REFERENCED_ROW_2' });
  });

  test('no legacy MongoDB id column: fresh start, nothing imported', async () => {
    await expect(insertEnquiry({ legacy_mongo_id: 'a'.repeat(24) })).rejects.toMatchObject({ code: 'ER_BAD_FIELD_ERROR' });
  });

  test('utf8mb4 text round-trips unchanged (Hindi, Marathi, emoji)', async () => {
    const message = 'नमस्कार, मला कर्ज हवे आहे 🙏 — test';
    const id = await insertEnquiry({ message });
    const [[row]] = await pool.query('SELECT message FROM enquiries WHERE id = ?', [id]);
    expect(row.message).toBe(message);
  });

  test('manual SMS retry requires the requesting admin', async () => {
    const enquiryId = await insertEnquiry();
    await expect(
      pool.query("INSERT INTO sms_notifications (enquiry_id, trigger_type) VALUES (?, 'manual_retry')", [enquiryId]),
    ).rejects.toMatchObject({ code: ER_CHECK_CONSTRAINT_VIOLATED });
    const [ok] = await pool.query("INSERT INTO sms_notifications (enquiry_id, trigger_type) VALUES (?, 'submission')", [enquiryId]);
    const [[row]] = await pool.query('SELECT status, provider, template_code FROM sms_notifications WHERE id = ?', [ok.insertId]);
    expect(row).toEqual({ status: 'pending', provider: 'fast2sms', template_code: 'enquiry_ack' });
  });

  test('business slug format enforced', async () => {
    await expect(pool.query("INSERT INTO businesses (slug, name) VALUES ('Bad Slug', 'X')")).rejects.toMatchObject({
      code: ER_CHECK_CONSTRAINT_VIOLATED,
    });
  });
});

describe('migrations are reversible in development', () => {
  const legacyColumn = async () => {
    const [rows] = await pool.query(
      `SELECT c.COLUMN_TYPE AS type, c.IS_NULLABLE AS nullable,
              (SELECT COUNT(*) FROM information_schema.STATISTICS st
               WHERE st.TABLE_SCHEMA = c.TABLE_SCHEMA AND st.TABLE_NAME = 'enquiries'
                 AND st.INDEX_NAME = 'uk_enquiries_legacy_mongo_id' AND st.NON_UNIQUE = 0) AS uniqueKey
       FROM information_schema.COLUMNS c
       WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME = 'enquiries' AND c.COLUMN_NAME = 'legacy_mongo_id'`,
    );
    return rows[0] ? { ...rows[0], uniqueKey: Number(rows[0].uniqueKey) } : null;
  };

  test('drop_legacy_mongo_id: down restores the column and key, up drops them, and up refuses to drop held values', async () => {
    const name = '20261206000001_drop_legacy_mongo_id.js';
    expect(await legacyColumn()).toBeNull();
    const [completed] = await knex.migrate.list();
    expect(completed.map((m) => m.name)).toContain(name);

    await knex.migrate.down({ name });
    expect(await legacyColumn()).toEqual({ type: 'char(24)', nullable: 'YES', uniqueKey: 1 });

    const id = await insertEnquiry({ legacy_mongo_id: 'b'.repeat(24) });
    await expect(knex.migrate.up({ name })).rejects.toThrow('Refusing to drop enquiries.legacy_mongo_id');
    expect(await legacyColumn()).not.toBeNull(); // nothing dropped

    await pool.query('UPDATE enquiries SET legacy_mongo_id = NULL WHERE id = ?', [id]);
    await knex.migrate.up({ name });
    expect(await legacyColumn()).toBeNull();
    const [, pending] = await knex.migrate.list();
    expect(pending).toEqual([]);
  });

  test('down/up/down leaves only knex bookkeeping, then up restores all tables', async () => {
    const count = async () => {
      const [[r]] = await pool.query(
        "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME NOT LIKE 'knex\\_%'",
        [env.DB_NAME],
      );
      return Number(r.n);
    };
    // Rows inserted by earlier tests reference businesses, so clear test rows first (test database only).
    await pool.query('DELETE FROM sms_notifications');
    await pool.query('DELETE FROM enquiries');
    await knex.migrate.rollback(undefined, true);
    expect(await count()).toBe(0);
    await knex.migrate.latest();
    expect(await count()).toBe(13);
    const [[b]] = await pool.query('SELECT COUNT(*) AS n FROM businesses');
    expect(Number(b.n)).toBe(6);
  });
});
