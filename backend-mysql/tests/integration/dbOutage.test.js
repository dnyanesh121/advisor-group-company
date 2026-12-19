'use strict';

// Finding B4 against a real MySQL server: when the database stops answering, requests end with
// a prompt 503, the enquiry that was in flight is never saved later, the pool recovers, and an
// identical resubmission never creates a duplicate.
const net = require('node:net');
const h = require('./helpers');
const { createPool } = require('../../src/config/database');
const { DUPLICATE_WINDOW_MINUTES } = require('../../src/modules/enquiries/submission');

/**
 * TCP proxy in front of MySQL that can "freeze" like a paused or unreachable server: while
 * frozen, bytes in both directions are HELD (as in the kernel buffers of a paused server) and
 * delivered on thaw. A client that closes while frozen has its close delivered after its
 * buffered bytes, exactly what the database sees after `docker pause` / `docker unpause`.
 */
function freezableProxy(target) {
  let frozen = false;
  const pairs = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect(target.port, target.host);
    const pair = { client, upstream, toServer: [], toClient: [], clientEnded: false };
    pairs.add(pair);
    client.on('data', (d) => (frozen ? pair.toServer.push(d) : upstream.write(d)));
    upstream.on('data', (d) => (frozen ? pair.toClient.push(d) : client.write(d)));
    client.on('close', () => {
      pair.clientEnded = true;
      if (!frozen) upstream.end();
    });
    upstream.on('close', () => client.destroy());
    client.on('error', () => {});
    upstream.on('error', () => {});
  });
  return {
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    freeze() {
      frozen = true;
    },
    thaw() {
      frozen = false;
      for (const p of pairs) {
        for (const d of p.toServer.splice(0)) p.upstream.write(d);
        for (const d of p.toClient.splice(0)) if (!p.client.destroyed) p.client.write(d);
        if (p.clientEnded) p.upstream.end();
      }
    },
    close: () => new Promise((resolve) => {
      for (const p of pairs) { p.client.destroy(); p.upstream.destroy(); }
      server.close(resolve);
    }),
  };
}

const DEADLINE_MS = 600;
const SITE = 'https://www.website.test';
let knex;
let pool; // direct pool, used to check what the database really holds
let proxy;
let proxied; // the application's pool, through the proxy
let app;

const enquiry = (over = {}) => ({ name: 'Outage Tester', mobile: '9811122233', email: 'outage@example.com', interest: 'Loans', message: 'Sent while the database hangs', ...over });
const count = async (where = '1 = 1', params = []) => Number((await pool.query(`SELECT COUNT(*) AS n FROM enquiries WHERE ${where}`, params))[0][0].n);
const appEnv = { ...h.env, CORS_PUBLIC_ORIGINS: [SITE] };
// A fresh app per submission keeps the in-memory public rate limiter (5 / 10 min / IP) out of the way.
const post = (body) => h.request(h.makeApp(proxied, { appEnv })).post('/api/contact').set('Origin', SITE).send(body);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  proxy = freezableProxy({ host: h.env.DB_HOST, port: h.env.DB_PORT });
  const port = await proxy.listen();
  proxied = createPool({ ...h.env, DB_PORT: port }, { deadlineMs: DEADLINE_MS });
  app = h.makeApp(proxied, { appEnv });
});

afterAll(async () => {
  proxy.thaw();
  await proxied.end().catch(() => {});
  await proxy.close();
  await pool.end();
  await knex.destroy();
});

describe('database stops answering (B4)', () => {
  test('baseline through the proxy: health ok, enquiry 201', async () => {
    expect((await h.request(app).get('/health')).body).toEqual({ status: 'ok', db: 'ok' });
    expect((await post(enquiry({ message: 'baseline' }))).status).toBe(201);
  });

  test('enquiry while the database hangs → 503 DB_UNAVAILABLE within the deadline, and it is NOT saved after the database returns', async () => {
    // Warm connections exist in the pool, so the hang hits an established connection (the B4 case).
    const before = await count();
    proxy.freeze();
    const t0 = Date.now();
    const res = await post(enquiry());
    const elapsed = Date.now() - t0;
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ success: false, code: 'DB_UNAVAILABLE', message: 'Service temporarily unavailable. Please try again shortly.' });
    expect(res.text).not.toMatch(/ETIMEDOUT|PROTOCOL|SELECT|INSERT|Outage Tester/);
    expect(elapsed).toBeLessThan(DEADLINE_MS + 1500);

    // The held bytes (BEGIN, SELECTs, possibly the INSERT) now reach MySQL, followed by the close
    // of the destroyed connection: MySQL rolls the open transaction back.
    proxy.thaw();
    await sleep(1500);
    expect(await count()).toBe(before);
    expect(await count('message = ?', ['Sent while the database hangs'])).toBe(0);
  });

  test('admin requests during the hang also get 503, never a 500 or a hang', async () => {
    const res0 = await h.request(app).post('/api/v1/admin/auth/login').send({ email: 'nobody@example.com', password: 'x'.repeat(12) });
    expect(res0.status).toBe(401); // database answering again
    proxy.freeze();
    const res = await h.request(app).get('/api/v1/admin/auth/me').set('Cookie', `${h.env.SESSION_COOKIE_NAME}=${'a'.repeat(43)}`);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('DB_UNAVAILABLE');
    const health = await h.request(app).get('/health');
    expect(health.status).toBe(503);
    proxy.thaw();
  });

  test('after the database returns, the pool recovers and the visitor\'s resubmission is saved exactly once', async () => {
    await sleep(500);
    expect((await h.request(app).get('/health')).body).toEqual({ status: 'ok', db: 'ok' });
    const first = await post(enquiry());
    expect(first.status).toBe(201);
    expect(await count('message = ?', ['Sent while the database hangs'])).toBe(1);
  });
});

describe('identical resubmission returns the saved enquiry (B4: commit outcome unknown to the visitor)', () => {
  const body = enquiry({ message: 'Resubmitted after an error', subject: 'Retry' });

  test('a second identical submission → 201 with the SAME id; one row, one SMS outbox row', async () => {
    const a = await post(body);
    const b = await post(body);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(await count('message = ?', [body.message])).toBe(1);
    const [[{ n }]] = await pool.query(
      'SELECT COUNT(*) AS n FROM sms_notifications s JOIN enquiries e ON e.id = s.enquiry_id WHERE e.public_id = ?',
      [a.body.data.id],
    );
    expect(Number(n)).toBe(1);
  });

  test('a duplicate after trimming/lower-casing (same stored values) is also recognised', async () => {
    const res = await post({ ...body, name: `  ${body.name} `, email: body.email.toUpperCase() });
    expect(res.status).toBe(201);
    expect(await count('message = ?', [body.message])).toBe(1);
  });

  test('any real difference creates a new enquiry: message case, mobile, email, business, subject', async () => {
    const variants = [
      { message: body.message.toUpperCase() },
      { mobile: '9811122299' },
      { email: 'other@example.com' },
      { interest: 'Insurance' },
      { subject: null },
      { name: 'Outage Tester Two' },
    ];
    for (const v of variants) expect((await post({ ...body, ...v })).status).toBe(201);
    expect(await count('mobile IN (?, ?)', ['9811122233', '9811122299'])).toBeGreaterThanOrEqual(variants.length + 1);
    // Exact comparison (the column's own collation is case-insensitive): the original plus the
    // five variants that kept the message, and one row with the upper-case message.
    expect(await count('message COLLATE utf8mb4_0900_bin = ?', [body.message])).toBe(variants.length);
    expect(await count('message COLLATE utf8mb4_0900_bin = ?', [body.message.toUpperCase()])).toBe(1);
  });

  test(`outside the ${DUPLICATE_WINDOW_MINUTES}-minute window, or after a soft delete, the same text is a new enquiry`, async () => {
    const old = enquiry({ message: 'Asked again later' });
    const a = await post(old);
    await pool.query(`UPDATE enquiries SET created_at = NOW(3) - INTERVAL ${DUPLICATE_WINDOW_MINUTES + 1} MINUTE WHERE public_id = ?`, [a.body.data.id]);
    const b = await post(old);
    expect(b.body.data.id).not.toBe(a.body.data.id);
    await pool.query('UPDATE enquiries SET deleted_at = NOW(3) WHERE public_id = ?', [b.body.data.id]);
    const c = await post(old);
    expect([a.body.data.id, b.body.data.id]).not.toContain(c.body.data.id);
    expect(await count('message = ?', [old.message])).toBe(3);
  });
});
