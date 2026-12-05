'use strict';

const h = require('./helpers');
const { ENQUIRY_LIMITS, codePointLength } = require('../../src/config/limits');
const { enquiryBody } = require('../../src/modules/enquiries/submission');

let knex;
let pool;
let columns;

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  const [rows] = await pool.query(
    `SELECT COLUMN_NAME AS name, DATA_TYPE AS type, CHARACTER_MAXIMUM_LENGTH AS chars, CHARACTER_OCTET_LENGTH AS bytes
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'enquiries'`,
  );
  columns = Object.fromEntries(rows.map((r) => [r.name, { type: r.type, chars: Number(r.chars), bytes: Number(r.bytes) }]));
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

/**
 * Guard against application/schema mismatch (AS1 interim decision). If either side changes
 * without the other, this suite fails. Column sizes themselves are NOT changed in Phase 4.
 */
describe('provisional AS1 limits match the schema', () => {
  test('limits are one frozen shared constant, marked provisional', () => {
    expect(Object.isFrozen(ENQUIRY_LIMITS)).toBe(true);
    expect(ENQUIRY_LIMITS).toEqual({ provisional: true, name: 100, subject: 150, message: 2000, email: 254 });
  });

  test('name and subject limits equal their VARCHAR sizes (characters)', () => {
    expect(columns.full_name).toMatchObject({ type: 'varchar', chars: ENQUIRY_LIMITS.name });
    expect(columns.subject).toMatchObject({ type: 'varchar', chars: ENQUIRY_LIMITS.subject });
    expect(columns.email).toMatchObject({ type: 'varchar', chars: ENQUIRY_LIMITS.email });
  });

  test('the message limit always fits its TEXT column, even at 4 bytes per character', () => {
    expect(columns.message.type).toBe('text');
    expect(ENQUIRY_LIMITS.message * 4).toBeLessThanOrEqual(columns.message.bytes);
  });

  test('the public validator enforces exactly these limits', () => {
    const base = { name: 'n', mobile: '9876543210' };
    for (const field of ['name', 'subject', 'message']) {
      const max = ENQUIRY_LIMITS[field];
      expect(enquiryBody.safeParse({ ...base, [field]: 'x'.repeat(max) }).success).toBe(true);
      expect(enquiryBody.safeParse({ ...base, [field]: 'x'.repeat(max + 1) }).success).toBe(false);
    }
  });

  test('every value the validator accepts at the limit is stored by MySQL without error', async () => {
    const [res] = await pool.query(
      'INSERT INTO enquiries (public_id, full_name, mobile, email, subject, message) VALUES (UUID(), ?, ?, ?, ?, ?)',
      ['🙏'.repeat(ENQUIRY_LIMITS.name), '9876543210', `${'a'.repeat(ENQUIRY_LIMITS.email - 12)}@example.com`, 'ß'.repeat(ENQUIRY_LIMITS.subject), '𝄞'.repeat(ENQUIRY_LIMITS.message)],
    );
    const [[row]] = await pool.query(
      'SELECT CHAR_LENGTH(full_name) AS n, CHAR_LENGTH(subject) AS s, CHAR_LENGTH(message) AS m, CHAR_LENGTH(email) AS e FROM enquiries WHERE id = ?',
      [res.insertId],
    );
    expect([Number(row.n), Number(row.s), Number(row.m), Number(row.e)]).toEqual([100, 150, 2000, 254]);
  });

  test('length is counted in code points, like MySQL CHAR_LENGTH', async () => {
    for (const text of ['abc', '🙏🙏', 'नमस्कार', '𝄞x', '']) {
      const [[row]] = await pool.query('SELECT CHAR_LENGTH(?) AS n', [text]);
      expect(codePointLength(text)).toBe(Number(row.n));
    }
  });
});
