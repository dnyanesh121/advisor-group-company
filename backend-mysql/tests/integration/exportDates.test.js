'use strict';

/**
 * Date filters in IST and Unicode round-trips for the enquiry list and CSV export.
 * Date-only `from` / `to` are whole calendar days in Asia/Kolkata (UTC+05:30); full
 * ISO timestamps keep their exact, inclusive meaning (src/lib/dateRange.js).
 */

const h = require('./helpers');
const { HEADER } = require('../../src/modules/enquiries/export');

let knex;
let pool;
let session;
const e = {};

/** Sets created_at to an exact instant (ISO string with offset). */
async function createdAt(publicId, iso) {
  await pool.query('UPDATE enquiries SET created_at = ? WHERE public_id = ?', [new Date(iso), publicId]);
}

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  session = await h.login(pool, 'super@test.local');

  // Around IST midnight on 14 March 2027 (13 March 18:30 UTC).
  const at = {
    dayBeforeLast: '2027-03-13T23:59:59.999+05:30', // 18:29:59.999Z on the 13th
    first: '2027-03-14T00:00:00.000+05:30', // 18:30:00.000Z on the 13th
    noon: '2027-03-14T12:00:00.000+05:30',
    last: '2027-03-14T23:59:59.999+05:30', // 18:29:59.999Z on the 14th
    nextFirst: '2027-03-15T00:00:00.000+05:30', // 18:30:00.000Z on the 14th
  };
  let mobile = 9200000001;
  for (const [key, iso] of Object.entries(at)) {
    e[key] = await h.insertEnquiry(pool, { business: 'loans', name: `Range ${key}`, mobile: String(mobile++) });
    await createdAt(e[key], iso);
  }

  // Devanagari and emoji (4-byte UTF-8) in every free-text field.
  e.unicode = await h.insertEnquiry(pool, {
    business: 'insurance',
    name: 'अनिता शर्मा 🙂',
    mobile: '9200000099',
    email: 'anita@example.com',
    subject: 'गृह कर्ज़ 🏠 — जानकारी',
    message: 'कृपया मुझे कॉल करें 🙏\nदूसरी पंक्ति, "उद्धरण" के साथ 😊👍🏽',
  });
  await createdAt(e.unicode, '2027-04-01T09:15:00.000+05:30');
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

/** Fresh app per test: its own export budget (10 / hour / user). */
async function exportIds(query) {
  const res = await h.downloadExport(h.makeApp(pool), session, query);
  expect(res.status).toBe(200);
  return h.parseCsv(res.body.toString('utf8').slice(1)).slice(1).map((r) => r[0]);
}

async function listIds(query) {
  const res = await h.as(h.makeApp(pool), session).get(`/enquiries${query}&limit=100`);
  expect(res.status).toBe(200);
  return res.body.data.map((x) => x.id);
}

describe('date-only filters are whole days in IST (Asia/Kolkata)', () => {
  test('from = to = one date: 00:00:00.000 to 23:59:59.999 IST, both ends included', async () => {
    const expected = [e.last, e.noon, e.first]; // newest first
    expect(await exportIds('?from=2027-03-14&to=2027-03-14')).toEqual(expected);
    expect(await listIds('?from=2027-03-14&to=2027-03-14')).toEqual(expected);
  });

  test('a date-only `to` includes the whole selected day and nothing of the next day', async () => {
    const ids = await exportIds('?from=2027-03-13&to=2027-03-14');
    expect(ids).toEqual([e.last, e.noon, e.first, e.dayBeforeLast]);
    expect(ids).not.toContain(e.nextFirst);
  });

  test('a date-only `from` starts at 00:00 IST, not 00:00 UTC', async () => {
    // 00:00 UTC on the 14th would wrongly drop `first` (18:30Z on the 13th) and keep `dayBeforeLast`.
    const ids = await exportIds('?from=2027-03-14&to=2027-03-15');
    expect(ids).toEqual([e.nextFirst, e.last, e.noon, e.first]);
    expect(ids).not.toContain(e.dayBeforeLast);
  });

  test('the next day starts exactly at 00:00 IST', async () => {
    expect(await exportIds('?from=2027-03-15&to=2027-03-15')).toEqual([e.nextFirst]);
    expect(await exportIds('?from=2027-03-13&to=2027-03-13')).toEqual([e.dayBeforeLast]);
  });

  test('ascending sort and the list give the same rows', async () => {
    expect(await exportIds('?from=2027-03-14&to=2027-03-14&sort=createdAt:asc')).toEqual([e.first, e.noon, e.last]);
    expect(await listIds('?from=2027-03-14&to=2027-03-14&sort=createdAt:asc')).toEqual([e.first, e.noon, e.last]);
  });
});

describe('full ISO timestamps keep their exact, inclusive meaning', () => {
  test('offset timestamps: both ends inclusive', async () => {
    expect(await exportIds('?from=2027-03-14T00:00:00.000%2B05:30&to=2027-03-14T23:59:59.999%2B05:30')).toEqual([e.last, e.noon, e.first]);
  });

  test('UTC timestamps one millisecond apart', async () => {
    expect(await exportIds('?from=2027-03-13T18:30:00.000Z&to=2027-03-14T18:29:59.998Z')).toEqual([e.noon, e.first]);
    expect(await exportIds('?from=2027-03-13T18:30:00.001Z&to=2027-03-14T18:29:59.999Z')).toEqual([e.last, e.noon]);
  });

  test('a date-only value and a timestamp can be combined', async () => {
    expect(await exportIds('?from=2027-03-14&to=2027-03-14T12:00:00%2B05:30')).toEqual([e.noon, e.first]);
    expect(await exportIds('?from=2027-03-14T12:00:00Z&to=2027-03-15')).toEqual([e.nextFirst, e.last]);
  });

  test('invalid dates and timestamps without an offset → 400', async () => {
    const app = h.makeApp(pool);
    for (const q of ['?to=2027-02-30', '?from=2027-13-01', '?from=2027-03-14T00:00:00', '?to=14-03-2027']) {
      const res = await h.as(app, session).get(`/enquiries/export${q}`);
      expect({ q, status: res.status }).toEqual({ q, status: 400 });
    }
  });

  test('the audit row records the filters exactly as given', async () => {
    await exportIds('?from=2027-03-14&to=2027-03-14');
    const audit = (await h.auditRows(pool, 'enquiry.exported')).at(-1);
    expect(audit.changes).toEqual({ filters: { from: '2027-03-14', to: '2027-03-14', sort: 'createdAt:desc', search: false }, rowCount: 3 });
  });
});

describe('Unicode round-trip (UTF-8 with BOM)', () => {
  test('Devanagari and emoji survive byte-for-byte in every text column', async () => {
    const res = await h.downloadExport(h.makeApp(pool), session, '?from=2027-04-01&to=2027-04-01');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect([...res.body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM

    const text = res.body.toString('utf8');
    expect(Buffer.from(text, 'utf8').equals(res.body)).toBe(true); // valid UTF-8, nothing replaced
    const rows = h.parseCsv(text.slice(1));
    expect(rows[0]).toEqual(HEADER);
    expect(rows).toHaveLength(2);
    const row = Object.fromEntries(HEADER.map((name, i) => [name, rows[1][i]]));
    expect(row).toMatchObject({
      'Enquiry ID': e.unicode,
      'Created At (UTC)': '2027-04-01T03:45:00.000Z',
      Business: 'Insurance',
      Name: 'अनिता शर्मा 🙂',
      Email: 'anita@example.com',
      Subject: 'गृह कर्ज़ 🏠 — जानकारी',
      Message: 'कृपया मुझे कॉल करें 🙏\nदूसरी पंक्ति, "उद्धरण" के साथ 😊👍🏽',
    });
  });

  test('the list API returns the same text, and search matches Devanagari', async () => {
    const res = await h.as(h.makeApp(pool), session).get(`/enquiries?q=${encodeURIComponent('शर्मा')}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((x) => [x.id, x.name, x.subject])).toEqual([[e.unicode, 'अनिता शर्मा 🙂', 'गृह कर्ज़ 🏠 — जानकारी']]);
  });
});
