'use strict';

/**
 * Fresh MySQL start (approved): no historical MongoDB enquiries are imported. A newly
 * migrated database holds reference data only, and both website forms can submit at once.
 * Synthetic data only, on the disposable *_test database.
 */
const h = require('./helpers');

let knex;
let pool;

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb()); // drops every table, then runs all migrations
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

const count = async (table) => Number((await pool.query(`SELECT COUNT(*) AS n FROM ${table}`))[0][0].n);

describe('fresh MySQL start', () => {
  test('a freshly migrated database has zero enquiries and no other operational data', async () => {
    for (const table of ['enquiries', 'enquiry_notes', 'sms_notifications', 'admin_users', 'admin_sessions', 'login_attempts', 'audit_logs']) {
      expect({ table, rows: await count(table) }).toEqual({ table, rows: 0 });
    }
    // Reference data only (design §3.6).
    expect(await count('businesses')).toBe(6);
    expect(await count('enquiry_statuses')).toBe(4);
    expect(await count('roles')).toBe(3);
  });

  test('all migrations are applied, including the legacy-id removal', async () => {
    const [completed, pending] = await knex.migrate.list();
    expect(pending).toEqual([]);
    expect(completed.map((m) => m.name)).toEqual([
      '20261205000001_initial_schema.js',
      '20261205000002_reference_data.js',
      '20261206000001_drop_legacy_mongo_id.js',
      '20261207000001_enquiry_required_fields_audit_indexes.js',
    ]);
    const [[{ n }]] = await pool.query(
      "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'enquiries' AND COLUMN_NAME = 'legacy_mongo_id'",
    );
    expect(Number(n)).toBe(0);
  });

  test('both website forms submit successfully into the empty database', async () => {
    const app = h.makeApp(pool);
    // F1 (business pages): name, mobile, email, interest, message.
    const f1 = await h.request(app).post('/api/contact').send({
      name: 'Synthetic Person One',
      mobile: '9000000101',
      email: 'synthetic.one@example.test',
      interest: 'Insurance',
      message: 'Synthetic enquiry',
    });
    // F2 (Contact Us page): name, email, mobile, subject, message; no interest.
    const f2 = await h.request(app).post('/api/contact').send({
      name: 'Synthetic Person Two',
      email: 'synthetic.two@example.test',
      mobile: '9000000102',
      subject: 'Synthetic subject',
      message: 'Synthetic enquiry two',
    });
    for (const res of [f1, f2]) {
      expect(res.status).toBe(201);
      expect(Object.keys(res.body.data).sort()).toEqual(['createdAt', 'id']);
    }

    const [rows] = await pool.query(
      `SELECT e.public_id, s.code AS status, b.slug AS business, sn.status AS sms, sn.status_reason AS reason
       FROM enquiries e JOIN enquiry_statuses s ON s.id = e.status_id
       LEFT JOIN businesses b ON b.id = e.business_id
       JOIN sms_notifications sn ON sn.enquiry_id = e.id
       ORDER BY e.id`,
    );
    expect(rows).toEqual([
      { public_id: f1.body.data.id, status: 'new', business: 'insurance', sms: 'skipped', reason: 'no_api_key' },
      { public_id: f2.body.data.id, status: 'new', business: null, sms: 'skipped', reason: 'no_api_key' },
    ]);
    expect(await count('enquiries')).toBe(2);
  });
});
