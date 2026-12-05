'use strict';

const h = require('./helpers');
const { createLogger } = require('../../src/lib/logger');
const { PUBLIC_LIMIT_MESSAGE } = require('../../src/middlewares/rateLimiters');
const { FAKE_SMS_KEY } = require('../fixtures');

let knex;
let pool;

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

const SITE = 'https://www.website.test';
const corsEnv = { ...h.env, CORS_PUBLIC_ORIGINS: [SITE] };
// A fresh app per test keeps the in-memory public rate limiter (5 / 10 min / IP) out of the way.
const fresh = (opts) => h.makeApp(pool, opts);
const post = (path, body, opts) => h.request(fresh(opts)).post(path).send(body);

// Exact payload shapes sent by the two website forms (§1.3).
// F1: components/Contactus.jsx (5 business pages). INITIAL = { name, mobile, email, interest, message }.
const F1 = (over = {}) => ({ name: 'Asha Patil', mobile: '9876543210', email: 'asha@example.com', interest: 'Loans', message: 'Need a home loan', ...over });
// F2: components/ContactUs/Getintouch.jsx (/contact-us). INITIAL = { name, email, mobile, subject, message }. No interest.
const F2 = (over = {}) => ({ name: 'Ravi Kumar', email: 'ravi@example.com', mobile: '9123456780', subject: 'Policy question', message: 'Please call me', ...over });
const F1_INTERESTS = { Insurance: 'insurance', 'Mutual Funds': 'mutual-funds', Loans: 'loans', 'Real Estate': 'real-estate', 'Web and Digital': 'web-digital' };

async function stored(publicId) {
  const [[row]] = await pool.query(
    `SELECT e.id, e.full_name, e.mobile, e.email, e.subject, e.message, e.deleted_at, e.assigned_admin_id, b.slug AS business, s.code AS status
     FROM enquiries e JOIN enquiry_statuses s ON s.id = e.status_id LEFT JOIN businesses b ON b.id = e.business_id
     WHERE e.public_id = ?`,
    [publicId],
  );
  return row;
}

async function outbox(publicId) {
  const [rows] = await pool.query(
    `SELECT s.trigger_type, s.status, s.status_reason, s.requested_by_admin_id, s.attempted_at, s.provider_request_id, s.error_message
     FROM sms_notifications s JOIN enquiries e ON e.id = s.enquiry_id WHERE e.public_id = ? ORDER BY s.id`,
    [publicId],
  );
  return rows;
}

async function count(table) {
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM ${table}`);
  return Number(n);
}

const errorsFor = (res) => res.body.errors.map((e) => e.field);

function capturingLogger() {
  const lines = [];
  const logger = createLogger({ level: 'info', destination: { write: (s) => lines.push(s) } });
  return { logger, text: () => lines.join('') };
}

describe('legacy form contract (BL1–BL8, AS3)', () => {
  test('F1 payload with a selected interest → 201, minimal body, mapped business, status new', async () => {
    const res = await post('/api/contact', F1());
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['data', 'success']);
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body.data).sort()).toEqual(['createdAt', 'id']);
    expect(res.body.data.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(res.body.data.createdAt).toISOString()).toBe(res.body.data.createdAt);
    // No PII echo (AS3).
    for (const v of Object.values(F1())) expect(res.text).not.toContain(v);
    expect(await stored(res.body.data.id)).toMatchObject({
      full_name: 'Asha Patil',
      mobile: '9876543210',
      email: 'asha@example.com',
      subject: null,
      message: 'Need a home loan',
      business: 'loans',
      status: 'new',
      deleted_at: null,
      assigned_admin_id: null,
    });
  });

  test('every F1 interest value maps to its business (C1, AS4)', async () => {
    for (const [interest, slug] of Object.entries(F1_INTERESTS)) {
      const res = await post('/api/contact', F1({ interest }));
      expect(res.status).toBe(201);
      expect((await stored(res.body.data.id)).business).toBe(slug);
    }
  });

  test('F1 with no interest selected ("") and an empty message → Unassigned, message NULL (§1.7)', async () => {
    const res = await post('/api/contact', F1({ interest: '', message: '' }));
    expect(res.status).toBe(201);
    expect(await stored(res.body.data.id)).toMatchObject({ business: null, message: null });
  });

  test('F2 payload (no interest field) → Unassigned, never auto-mapped to Group of Companies (C1, C8)', async () => {
    const res = await post('/api/contact', F2());
    expect(res.status).toBe(201);
    expect(await stored(res.body.data.id)).toMatchObject({ business: null, subject: 'Policy question', message: 'Please call me' });
  });

  test('F2 with an empty subject stores NULL', async () => {
    const res = await post('/api/contact', F2({ subject: '' }));
    expect(res.status).toBe(201);
    expect((await stored(res.body.data.id)).subject).toBeNull();
  });

  test('versioned alias POST /api/v1/enquiries behaves the same (§4.3)', async () => {
    const res = await post('/api/v1/enquiries', F1({ interest: 'Group of Companies' }));
    expect(res.status).toBe(201);
    expect(Object.keys(res.body.data).sort()).toEqual(['createdAt', 'id']);
    expect((await stored(res.body.data.id)).business).toBe('group-of-companies');
  });

  test('unknown fields are stripped, never applied (§4.4)', async () => {
    const res = await post('/api/contact', { ...F2(), status: 'closed', business_id: 1, assigned_admin_id: 1, deleted_at: '2020-01-01', id: 5 });
    expect(res.status).toBe(201);
    expect(await stored(res.body.data.id)).toMatchObject({ status: 'new', business: null, assigned_admin_id: null, deleted_at: null });
  });

  test('values are trimmed; email lower-cased (§4.8)', async () => {
    const res = await post('/api/contact', F1({ name: '  Asha  ', email: ' Asha@Example.COM ', interest: ' Insurance ', message: '  hi  ' }));
    expect(res.status).toBe(201);
    expect(await stored(res.body.data.id)).toMatchObject({ full_name: 'Asha', email: 'asha@example.com', business: 'insurance', message: 'hi' });
  });

  test('null optional fields are treated as not supplied', async () => {
    const res = await post('/api/contact', { name: 'N', mobile: '9000000000', email: null, interest: null, subject: null, message: null });
    expect(res.status).toBe(201);
    expect(await stored(res.body.data.id)).toMatchObject({ email: null, business: null, subject: null, message: null });
  });

  test('GET /api/contact is still always 401 (C9, AS10)', async () => {
    const res = await h.request(fresh({ appEnv: corsEnv })).get('/api/contact').set('Origin', SITE);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, message: 'Authentication required' });
  });
});

describe('validation (BL1, BL2, D4, AS2, AS4)', () => {
  test('400 body keeps the legacy shape with field errors', async () => {
    const res = await post('/api/contact', {});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, message: 'Validation failed' });
    expect(errorsFor(res).sort()).toEqual(['mobile', 'name']);
    expect(res.body.errors.find((e) => e.field === 'name').message).toBe('Name is required');
    expect(res.body.errors.find((e) => e.field === 'mobile').message).toBe('Mobile is required');
  });

  test('name required, trimmed non-empty, no control characters', async () => {
    for (const name of ['', '   ', 'Bad\u0000Name', 'Tab\tName', 'New\nLine', 'Del\u007f']) {
      const res = await post('/api/contact', F2({ name }));
      expect(res.status).toBe(400);
      expect(errorsFor(res)).toEqual(['name']);
    }
  });

  test('mobile must be exactly 10 digits, as a string, without spaces', async () => {
    for (const mobile of ['987654321', '98765432100', '98765abcde', ' 9876543210', '98765 43210', 9876543210, '']) {
      const res = await post('/api/contact', F2({ mobile }));
      expect(res.status).toBe(400);
      expect(errorsFor(res)).toEqual(['mobile']);
    }
    // No starting-digit rule (D4).
    expect((await post('/api/contact', F2({ mobile: '0123456789' }))).status).toBe(201);
  });

  test('email optional; when present, no stricter than browser type=email (AS2)', async () => {
    for (const email of ['a@b', 'user@localhost', 'first.last+tag@sub.example.co.in']) {
      expect((await post('/api/contact', F2({ email }))).status).toBe(201);
    }
    for (const email of ['bad@', '@example.com', 'a b@example.com', 'a@b..c', 'plainaddress']) {
      const res = await post('/api/contact', F2({ email }));
      expect(res.status).toBe(400);
      expect(errorsFor(res)).toEqual(['email']);
    }
    const res = await post('/api/contact', F2({ email: '' }));
    expect(res.status).toBe(201);
    expect((await stored(res.body.data.id)).email).toBeNull();
    const absent = F2();
    delete absent.email;
    expect((await post('/api/contact', absent)).status).toBe(201);
  });

  test('interest: exact and case-sensitive after trimming; unknown → 400 (AS4, D4)', async () => {
    for (const interest of ['insurance', 'INSURANCE', 'Loan', 'Gold', 'loans', 'x'.repeat(500)]) {
      const res = await post('/api/contact', F1({ interest }));
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([{ field: 'interest', message: 'Unknown interest' }]);
    }
  });

  test('an inactive business is not accepted as an interest', async () => {
    await pool.query("UPDATE businesses SET is_active = FALSE WHERE slug = 'real-estate'");
    try {
      expect((await post('/api/contact', F1({ interest: 'Real Estate' }))).status).toBe(400);
    } finally {
      await pool.query("UPDATE businesses SET is_active = TRUE WHERE slug = 'real-estate'");
    }
  });

  test('wrong types → 400', async () => {
    const cases = [
      [{ name: 123 }, 'name'],
      [{ subject: { a: 1 } }, 'subject'],
      [{ message: ['x'] }, 'message'],
      [{ email: 5 }, 'email'],
      [{ interest: true }, 'interest'],
    ];
    for (const [over, field] of cases) {
      const res = await post('/api/contact', F2(over));
      expect(res.status).toBe(400);
      expect(errorsFor(res)).toEqual([field]);
    }
  });

  test('rejected submissions store nothing', async () => {
    const before = await count('enquiries');
    await post('/api/contact', F1({ interest: 'Gold' }));
    await post('/api/contact', F1({ mobile: '1' }));
    expect(await count('enquiries')).toBe(before);
  });
});

describe('provisional AS1 limits (name 100, subject 150, message 2000; code points)', () => {
  test('values at the limit are accepted and stored unchanged', async () => {
    const body = F2({ name: 'n'.repeat(100), subject: 's'.repeat(150), message: 'm'.repeat(2000) });
    const res = await post('/api/contact', body);
    expect(res.status).toBe(201);
    const row = await stored(res.body.data.id);
    expect([row.full_name.length, row.subject.length, row.message.length]).toEqual([100, 150, 2000]);
  });

  test('one character over → 400, never truncated', async () => {
    for (const [field, max] of [['name', 100], ['subject', 150], ['message', 2000]]) {
      const res = await post('/api/contact', F2({ [field]: 'x'.repeat(max + 1) }));
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([{ field, message: `Must be at most ${max} characters` }]);
    }
  });

  test('emoji and Indic text count as characters, exactly as MySQL does', async () => {
    const name = '🙏'.repeat(100); // 100 code points, 200 UTF-16 units
    const res = await post('/api/contact', F2({ name, message: 'नमस्कार 🙏' }));
    expect(res.status).toBe(201);
    expect(await stored(res.body.data.id)).toMatchObject({ full_name: name, message: 'नमस्कार 🙏' });
    expect((await post('/api/contact', F2({ name: '🙏'.repeat(101) }))).status).toBe(400);
  });

  test('email over 254 → 400', async () => {
    const res = await post('/api/contact', F2({ email: `${'a'.repeat(245)}@example.com` }));
    expect(res.status).toBe(400);
    expect(errorsFor(res)).toEqual(['email']);
  });
});

describe('request handling (§4.3, §4.8, §4.9)', () => {
  test('non-JSON body → 415', async () => {
    const res = await h.request(fresh()).post('/api/contact').set('Content-Type', 'text/plain').send('name=x');
    expect(res.status).toBe(415);
    expect(res.body.success).toBe(false);
  });

  test('form-encoded body → 415', async () => {
    const res = await h.request(fresh()).post('/api/contact').type('form').send({ name: 'x', mobile: '9876543210' });
    expect(res.status).toBe(415);
  });

  test('malformed JSON → 400', async () => {
    const res = await h.request(fresh()).post('/api/contact').set('Content-Type', 'application/json').send('{"name":');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, message: 'Invalid JSON body' });
  });

  test('body over 16 kB → 413', async () => {
    const res = await post('/api/contact', F2({ message: 'x'.repeat(17 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ success: false, message: 'Request body too large' });
  });

  test('JSON array or scalar body → 400', async () => {
    expect((await h.request(fresh()).post('/api/contact').set('Content-Type', 'application/json').send('[]')).status).toBe(400);
  });

  test('POST without a body → 400', async () => {
    const res = await h.request(fresh()).post('/api/contact');
    expect(res.status).toBe(400);
    expect(errorsFor(res).sort()).toEqual(['mobile', 'name']);
  });

  test('enquiry and outbox row are one transaction: an outbox failure stores nothing and returns a generic 500', async () => {
    const failing = Object.create(pool);
    failing.getConnection = async () => {
      const conn = await pool.getConnection();
      const query = conn.query.bind(conn);
      conn.query = (sql, params) =>
        /INSERT INTO sms_notifications/.test(sql) ? Promise.reject(Object.assign(new Error('boom'), { code: 'ER_FAKE' })) : query(sql, params);
      return conn;
    };
    const before = await count('enquiries');
    const res = await h.request(h.makeApp(failing, { sms: h.makeSms(pool) })).post('/api/contact').send(F1());
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ success: false, message: 'Internal server error' });
    expect(res.text).not.toContain('boom');
    expect(await count('enquiries')).toBe(before);
  });
});

describe('SMS on submission (§4.4, §4.10, BL5, BL6)', () => {
  test('no FAST2SMS_API_KEY → outbox row skipped/no_api_key, nothing sent (BL6)', async () => {
    const res = await post('/api/contact', F1());
    expect(res.status).toBe(201);
    expect(await outbox(res.body.data.id)).toEqual([
      expect.objectContaining({ trigger_type: 'submission', status: 'skipped', status_reason: 'no_api_key', attempted_at: null }),
    ]);
  });

  test('with a key: one pending row in the same transaction, then sent with the exact legacy request', async () => {
    const transport = h.fakeTransport();
    const sms = h.makeSms(pool, { transport });
    const res = await h.request(h.makeApp(pool, { sms })).post('/api/contact').send(F1({ mobile: '9555500001' }));
    expect(res.status).toBe(201);
    await sms.drain();
    const [row] = await outbox(res.body.data.id);
    expect(row).toMatchObject({ trigger_type: 'submission', status: 'sent', status_reason: null, provider_request_id: 'fake-req-1' });
    expect(row.attempted_at).toBeInstanceOf(Date);
    expect(transport.calls).toHaveLength(1);
    const call = transport.calls[0];
    expect(call.url).toBe('https://www.fast2sms.com/dev/bulkV2');
    expect(call.init.method).toBe('POST');
    expect(call.init.headers).toEqual({ authorization: FAKE_SMS_KEY, 'Content-Type': 'application/json' });
    expect(call.body).toEqual({
      route: 'q',
      message:
        'Hi Asha Patil, thank you for contacting First Advisors Insurance. Our team will get back to you shortly. For help call 1800-890-9195.',
      language: 'english',
      flash: 0,
      numbers: '9555500001',
    });
  });

  test('an SMS failure never fails the submission (BL5, D5)', async () => {
    const transport = h.fakeTransport(() => new Error('provider down'));
    const sms = h.makeSms(pool, { transport });
    const res = await h.request(h.makeApp(pool, { sms })).post('/api/contact').send(F2({ mobile: '9555500002' }));
    expect(res.status).toBe(201);
    await sms.drain();
    expect(await outbox(res.body.data.id)).toEqual([expect.objectContaining({ status: 'failed', status_reason: 'provider_error' })]);
    expect((await stored(res.body.data.id)).status).toBe('new');
  });

  test('a provider rejection is recorded as failed/provider_error; the submission still succeeds', async () => {
    const transport = h.fakeTransport({ return: false, message: ['Invalid Numbers'] });
    const sms = h.makeSms(pool, { transport });
    const res = await h.request(h.makeApp(pool, { sms })).post('/api/contact').send(F2({ mobile: '9555500003' }));
    expect(res.status).toBe(201);
    await sms.drain();
    const [row] = await outbox(res.body.data.id);
    expect(row).toMatchObject({ status: 'failed', status_reason: 'provider_error', error_message: 'Provider rejected: ["Invalid Numbers"]' });
  });
});

describe('public rate limit (AS8: 5 / 10 min / IP, §4.13)', () => {
  test('6th request → 429 with the approved message and Retry-After', async () => {
    const app = fresh();
    for (let i = 0; i < 5; i += 1) {
      expect((await h.request(app).post('/api/contact').send(F2())).status).toBe(201);
    }
    const res = await h.request(app).post('/api/contact').send(F2());
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ success: false, message: PUBLIC_LIMIT_MESSAGE });
    expect(PUBLIC_LIMIT_MESSAGE).toBe(
      'Too many enquiries from your network. Please try again in a few minutes or call 1800-890-9195.',
    );
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  test('invalid submissions count too; the alias shares the same budget', async () => {
    const app = fresh();
    for (let i = 0; i < 3; i += 1) await h.request(app).post('/api/contact').send({});
    for (let i = 0; i < 2; i += 1) await h.request(app).post('/api/v1/enquiries').send({});
    expect((await h.request(app).post('/api/v1/enquiries').send(F2())).status).toBe(429);
    expect((await h.request(app).post('/api/contact').send(F2())).status).toBe(429);
  });

  test('every 429 is logged with a hashed IP and request id only, never the IP or form content', async () => {
    const cap = capturingLogger();
    const app = fresh({ logger: cap.logger });
    for (let i = 0; i < 6; i += 1) await h.request(app).post('/api/contact').send(F2({ name: 'Limited Person' }));
    const line = cap.text().split('\n').find((l) => l.includes('public enquiry rate limit exceeded'));
    const entry = JSON.parse(line);
    expect(entry.ipHash).toMatch(/^[0-9a-f]{16}$/);
    expect(entry.reqId).toMatch(/^[0-9a-f-]{36}$/);
    expect(line).not.toMatch(/127\.0\.0\.1|::1/);
    expect(cap.text()).not.toContain('Limited Person');
  });

  test('a CORS preflight does not consume the budget', async () => {
    const app = fresh({ appEnv: corsEnv });
    for (let i = 0; i < 10; i += 1) {
      await h.request(app).options('/api/contact').set('Origin', SITE).set('Access-Control-Request-Method', 'POST');
    }
    expect((await h.request(app).post('/api/contact').set('Origin', SITE).send(F2())).status).toBe(201);
  });
});

describe('public CORS (§5.3, E4)', () => {
  const app = () => fresh({ appEnv: corsEnv });

  test('preflight from an allowed origin → 204, POST only, Content-Type only, no credentials', async () => {
    const res = await h
      .request(app())
      .options('/api/contact')
      .set('Origin', SITE)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
    expect(res.headers['access-control-allow-methods']).toBe('POST');
    expect(res.headers['access-control-allow-headers']).toBe('Content-Type');
    expect(res.headers['access-control-max-age']).toBe('600');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    expect(res.headers.vary).toMatch(/Origin/);
  });

  test('the alias path has the same CORS behaviour', async () => {
    const res = await h.request(app()).options('/api/v1/enquiries').set('Origin', SITE).set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBe(204);
  });

  test('preflight from another origin → 403 without CORS headers', async () => {
    const res = await h.request(app()).options('/api/contact').set('Origin', 'https://evil.test').set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('preflight for a method other than POST → 403', async () => {
    const res = await h.request(app()).options('/api/contact').set('Origin', SITE).set('Access-Control-Request-Method', 'GET');
    expect(res.status).toBe(403);
    const none = await h.request(app()).options('/api/contact').set('Origin', SITE);
    expect(none.status).toBe(403);
  });

  test('OPTIONS without an Origin → 204 and no CORS headers', async () => {
    const res = await h.request(app()).options('/api/contact');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('POST from an allowed origin → 201 with the origin echoed', async () => {
    const res = await h.request(app()).post('/api/contact').set('Origin', SITE).send(F1());
    expect(res.status).toBe(201);
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
  });

  test('POST from another origin → 403 and nothing stored', async () => {
    const before = await count('enquiries');
    const res = await h.request(app()).post('/api/contact').set('Origin', 'https://evil.test').send(F1());
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ success: false, code: 'ORIGIN_NOT_ALLOWED' });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(await count('enquiries')).toBe(before);
  });

  test('origins are matched exactly (scheme, host and port)', async () => {
    for (const origin of ['http://www.website.test', 'https://website.test', 'https://www.website.test:8443', `${SITE}.evil.test`]) {
      expect((await h.request(app()).post('/api/contact').set('Origin', origin).send(F1())).status).toBe(403);
    }
  });

  test('clients without an Origin header (non-browser) are allowed', async () => {
    const res = await h.request(app()).post('/api/contact').send(F1());
    expect(res.status).toBe(201);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('logging (§4.9)', () => {
  test('a submission logs ids only, never customer data', async () => {
    const cap = capturingLogger();
    const transport = h.fakeTransport(() => new Error('down'));
    const sms = h.makeSms(pool, { transport, logger: cap.logger });
    const body = F1({ name: 'Secret Name', mobile: '9555512345', email: 'secret@example.com', message: 'secret message' });
    const res = await h.request(h.makeApp(pool, { sms, logger: cap.logger })).post('/api/contact').send(body);
    expect(res.status).toBe(201);
    await sms.drain();
    const text = cap.text();
    expect(text).toContain('enquiry received');
    expect(text).toContain('sms send failed');
    for (const v of ['Secret Name', '9555512345', 'secret@example.com', 'secret message', FAKE_SMS_KEY]) expect(text).not.toContain(v);
  });
});
