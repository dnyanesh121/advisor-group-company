'use strict';

const h = require('./helpers');
const { createSmsService } = require('../../src/modules/sms/service');
const { createFast2SmsClient } = require('../../src/modules/sms/fast2sms');
const { startSmsOutboxSweeper } = require('../../src/jobs/smsOutboxSweeper');
const { startSessionSweeper } = require('../../src/jobs/sessionSweeper');
const { SECURITY } = require('../../src/config/security');
const { FAKE_SMS_KEY } = require('../fixtures');

let knex;
let pool;
const u = {};
const s = {};
let nextMobile = 9100000000;
const mobile = () => String((nextMobile += 1));

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  u.super = await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  u.loans = await h.createUser(pool, { email: 'loans@test.local', name: 'Loans Admin', role: 'admin', businesses: ['loans'] });
  u.ins = await h.createUser(pool, { email: 'ins@test.local', name: 'Insurance Admin', role: 'admin', businesses: ['insurance'] });
  u.viewer = await h.createUser(pool, { email: 'viewer@test.local', name: 'Loans Viewer', role: 'viewer', businesses: ['loans'] });
  for (const k of ['super', 'loans', 'ins', 'viewer']) s[k] = await h.login(pool, `${k}@test.local`);
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

beforeEach(() => jest.clearAllMocks());

async function enquiryId(publicId) {
  const [[r]] = await pool.query('SELECT id FROM enquiries WHERE public_id = ?', [publicId]);
  return r.id;
}

/** Inserts an outbox row directly. `attemptedMinutesAgo` / `claimedMinutesAgo` set the timestamps. */
async function insertSms(publicId, { status = 'pending', reason = null, attemptedMinutesAgo = null, claimedMinutesAgo = null } = {}) {
  const at = (m) => (m === null ? 'NULL' : `NOW(3) - INTERVAL ${Number(m)} MINUTE`);
  const [r] = await pool.query(
    `INSERT INTO sms_notifications (enquiry_id, trigger_type, status, status_reason, attempted_at, claimed_at)
     VALUES (?, 'submission', ?, ?, ${at(attemptedMinutesAgo)}, ${at(claimedMinutesAgo)})`,
    [await enquiryId(publicId), status, reason],
  );
  return r.insertId;
}

async function smsRow(id) {
  const [[r]] = await pool.query('SELECT * FROM sms_notifications WHERE id = ?', [id]);
  return r;
}

async function smsRows(publicId) {
  const [rows] = await pool.query(
    'SELECT s.* FROM sms_notifications s JOIN enquiries e ON e.id = s.enquiry_id WHERE e.public_id = ? ORDER BY s.id',
    [publicId],
  );
  return rows;
}

const newEnquiry = (opts = {}) => h.insertEnquiry(pool, { business: 'loans', mobile: mobile(), ...opts });

function service(transport, opts = {}) {
  return h.makeSms(pool, { transport, logger, ...opts });
}

describe('dispatcher (§4.10)', () => {
  test('pending → sent, with provider request id and attempted_at', async () => {
    const transport = h.fakeTransport();
    const id = await insertSms(await newEnquiry({ name: 'Meera' }));
    expect(await service(transport).dispatch(id)).toBe('sent');
    expect(await smsRow(id)).toMatchObject({ status: 'sent', provider_request_id: 'fake-req-1', status_reason: null });
    expect((await smsRow(id)).attempted_at).toBeInstanceOf(Date);
    expect(transport.calls[0].body.message).toContain('Hi Meera, thank you for contacting First Advisors Insurance.');
  });

  test('a provider response without a request id stores NULL', async () => {
    const transport = h.fakeTransport({ return: true });
    const id = await insertSms(await newEnquiry());
    await service(transport).dispatch(id);
    expect((await smsRow(id)).provider_request_id).toBeNull();
  });

  test('only the claimer sends: concurrent dispatches of one row send exactly once', async () => {
    const transport = h.fakeTransport();
    const sms = service(transport);
    const id = await insertSms(await newEnquiry());
    const results = await Promise.all([sms.dispatch(id), sms.dispatch(id), sms.dispatch(id)]);
    expect(results.filter((r) => r === 'sent')).toHaveLength(1);
    expect(results.filter((r) => r === 'not_claimed')).toHaveLength(2);
    expect(transport.calls).toHaveLength(1);
  });

  test('rows that are not pending are never sent', async () => {
    const transport = h.fakeTransport();
    const e = await newEnquiry();
    for (const [status, reason] of [['sent', null], ['failed', 'provider_error'], ['skipped', 'daily_cap'], ['sending', null]]) {
      expect(await service(transport).dispatch(await insertSms(e, { status, reason }))).toBe('not_claimed');
    }
    expect(transport.calls).toHaveLength(0);
  });

  test('without a key, a pending row is recorded as skipped/no_api_key (BL6)', async () => {
    const id = await insertSms(await newEnquiry());
    expect(await service(undefined).dispatch(id)).toBe('skipped');
    expect(await smsRow(id)).toMatchObject({ status: 'skipped', status_reason: 'no_api_key', attempted_at: null });
  });

  test('3 attempts per mobile per 24 h: the 4th is skipped/daily_cap and never sent (D5, AS15)', async () => {
    const transport = h.fakeTransport();
    const m = mobile();
    const e1 = await newEnquiry({ mobile: m });
    const e2 = await newEnquiry({ mobile: m, business: 'insurance' }); // cap is per mobile, across enquiries
    await insertSms(e1, { status: 'sent', attemptedMinutesAgo: 60 });
    await insertSms(e1, { status: 'failed', reason: 'provider_error', attemptedMinutesAgo: 30 });
    await insertSms(e2, { status: 'failed', reason: 'unknown_outcome', attemptedMinutesAgo: 10 });
    const id = await insertSms(e2);
    expect(await service(transport).dispatch(id)).toBe('daily_cap');
    expect(await smsRow(id)).toMatchObject({ status: 'skipped', status_reason: 'daily_cap', attempted_at: null });
    expect(transport.calls).toHaveLength(0);
  });

  test('attempts older than 24 h, skipped rows and unattempted rows do not count toward the cap', async () => {
    const transport = h.fakeTransport();
    const e = await newEnquiry();
    await insertSms(e, { status: 'sent', attemptedMinutesAgo: 24 * 60 + 5 });
    await insertSms(e, { status: 'failed', reason: 'provider_error', attemptedMinutesAgo: 25 * 60 });
    await insertSms(e, { status: 'skipped', reason: 'daily_cap' });
    await insertSms(e, { status: 'skipped', reason: 'no_api_key' });
    await insertSms(e, { status: 'failed', reason: 'unknown_outcome' }); // never attempted
    const id = await insertSms(e);
    expect(await service(transport).dispatch(id)).toBe('sent');
  });

  test('provider rejection → failed/provider_error with a sanitised message (key never stored)', async () => {
    const transport = h.fakeTransport({ return: false, message: `bad key ${FAKE_SMS_KEY}` });
    const id = await insertSms(await newEnquiry());
    expect(await service(transport).dispatch(id)).toBe('failed');
    const row = await smsRow(id);
    expect(row).toMatchObject({ status: 'failed', status_reason: 'provider_error' });
    expect(row.error_message).toBe('Provider rejected: "bad key [REDACTED]"');
    expect(logger.warn).toHaveBeenCalledWith({ smsId: String(id), reason: 'provider_error' }, 'sms send failed');
  });

  test('provider timeout → failed/timeout', async () => {
    const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    const client = createFast2SmsClient({ apiKey: FAKE_SMS_KEY, transport: hang, timeoutMs: 20 });
    const id = await insertSms(await newEnquiry());
    expect(await createSmsService({ pool, logger, client }).dispatch(id)).toBe('failed');
    expect(await smsRow(id)).toMatchObject({ status: 'failed', status_reason: 'timeout', error_message: 'Provider request timed out' });
  });

  test('an unexpected client error is recorded without its text', async () => {
    const client = { send: async () => { throw new TypeError(`internal ${FAKE_SMS_KEY}`); } };
    const id = await insertSms(await newEnquiry());
    expect(await createSmsService({ pool, logger, client }).dispatch(id)).toBe('failed');
    expect(await smsRow(id)).toMatchObject({ status: 'failed', status_reason: 'provider_error', error_message: 'Unexpected send error' });
  });

  test('per-mobile lock busy → row returned to pending untouched, then sent once the lock is free', async () => {
    const transport = h.fakeTransport();
    const m = mobile();
    const id = await insertSms(await newEnquiry({ mobile: m }));
    const holder = await pool.getConnection();
    try {
      await holder.query('SELECT GET_LOCK(?, 0)', [`sms:${m}`]);
      expect(await service(transport, { lockWaitSeconds: 0 }).dispatch(id)).toBe('lock_timeout');
      expect(await smsRow(id)).toMatchObject({ status: 'pending', claimed_at: null, attempted_at: null });
      expect(transport.calls).toHaveLength(0);
    } finally {
      await holder.query('SELECT RELEASE_LOCK(?)', [`sms:${m}`]);
      holder.release();
    }
    expect(await service(transport).dispatch(id)).toBe('sent');
  });

  test('dispatchSoon never throws into the caller; errors are logged and drain() waits', async () => {
    const broken = { query: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'ECONNRESET' })) };
    const sms = createSmsService({ pool: broken, logger, client: null });
    sms.dispatchSoon(1);
    await sms.drain();
    expect(logger.warn).toHaveBeenCalledWith({ smsId: '1', code: 'ECONNRESET' }, 'sms dispatch error');
    await sms.drain(); // nothing in flight
  });
});

describe('SMS outbox sweeper (P7, AS7)', () => {
  test('rows stuck in sending > 5 min → failed/unknown_outcome, never re-sent; recent ones untouched', async () => {
    const transport = h.fakeTransport();
    const e = await newEnquiry();
    const stuck = await insertSms(e, { status: 'sending', claimedMinutesAgo: 6, attemptedMinutesAgo: 6 });
    const recent = await insertSms(e, { status: 'sending', claimedMinutesAgo: 4, attemptedMinutesAgo: 4 });
    const result = await service(transport).sweep();
    expect(result.stuck).toBe(1);
    expect(await smsRow(stuck)).toMatchObject({ status: 'failed', status_reason: 'unknown_outcome' });
    expect((await smsRow(stuck)).completed_at).toBeInstanceOf(Date);
    expect(await smsRow(recent)).toMatchObject({ status: 'sending', status_reason: null });
    expect(transport.calls).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith({ stuck: 1 }, 'sms sweeper: sending rows marked failed/unknown_outcome');
    await pool.query("UPDATE sms_notifications SET status = 'failed', status_reason = 'provider_error' WHERE id = ?", [recent]);
  });

  test('sends pending rows oldest first; failed rows are not retried automatically (AS7)', async () => {
    const transport = h.fakeTransport();
    const a = await insertSms(await newEnquiry());
    const b = await insertSms(await newEnquiry());
    const failed = await insertSms(await newEnquiry(), { status: 'failed', reason: 'provider_error' });
    const result = await service(transport).sweep();
    expect(result.processed).toBe(2);
    expect((await smsRow(a)).status).toBe('sent');
    expect((await smsRow(b)).status).toBe('sent');
    expect((await smsRow(failed)).status).toBe('failed');
    expect(transport.calls).toHaveLength(2);
    expect((await service(transport).sweep()).processed).toBe(0);
  });

  test('a dispatch error during a sweep is logged and the sweep continues', async () => {
    const a = await insertSms(await newEnquiry());
    const b = await insertSms(await newEnquiry());
    const flaky = Object.create(pool);
    flaky.query = (sql, params) =>
      /JOIN enquiries e ON e.id = s.enquiry_id WHERE s.id = \?/.test(sql) && Number(params[0]) === Number(a)
        ? Promise.reject(Object.assign(new Error('x'), { code: 'ER_FAKE' }))
        : pool.query(sql, params);
    const transport = h.fakeTransport();
    const sms = createSmsService({ pool: flaky, logger, client: createFast2SmsClient({ apiKey: FAKE_SMS_KEY, transport }) });
    await sms.sweep();
    expect(logger.warn).toHaveBeenCalledWith({ smsId: String(a), code: 'ER_FAKE' }, 'sms sweeper: dispatch error');
    expect((await smsRow(b)).status).toBe('sent');
    // The row that errored after its claim is left in `sending`; the next sweeps fail it after 5 min.
    expect((await smsRow(a)).status).toBe('sending');
    await pool.query("UPDATE sms_notifications SET status = 'failed', status_reason = 'provider_error' WHERE id = ?", [a]);
  });

  test('job: runs sweep() on its own 60 s timer, skips overlapping ticks, logs failures, stops cleanly', async () => {
    expect(SECURITY.sms.outboxSweeperIntervalMs).toBe(60_000);
    let release;
    const sms = { sweep: jest.fn(() => new Promise((r) => { release = r; })) };
    const job = startSmsOutboxSweeper(sms, logger);
    const first = job.tick();
    await job.tick(); // skipped while the first is running
    expect(sms.sweep).toHaveBeenCalledTimes(1);
    release();
    await first;
    job.stop();
    const failing = startSmsOutboxSweeper({ sweep: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'ECONNRESET' })) }, logger, { intervalMs: 60_000 });
    await failing.tick();
    failing.stop();
    expect(logger.warn).toHaveBeenCalledWith({ code: 'ECONNRESET' }, 'sms outbox sweeper failed');
  });

  test('the outbox sweeper and the session sweeper are separate jobs that run independently (P7)', async () => {
    const sms = { sweep: jest.fn().mockResolvedValue({}) };
    const sessionPool = { query: jest.fn().mockResolvedValue([{ affectedRows: 0 }]) };
    const outboxJob = startSmsOutboxSweeper(sms, logger);
    const sessionJob = startSessionSweeper(sessionPool, logger);
    await outboxJob.tick();
    expect(sms.sweep).toHaveBeenCalledTimes(1);
    expect(sessionPool.query).not.toHaveBeenCalled();
    await sessionJob.tick();
    expect(sms.sweep).toHaveBeenCalledTimes(1);
    outboxJob.stop();
    sessionJob.stop();
  });
});

describe('manual SMS retry POST /enquiries/:id/sms/retry (§4.10, AS7)', () => {
  const retry = (app, session, publicId, body) => h.as(app, session).post(`/enquiries/${publicId}/sms/retry`).send(body);
  let transport;
  let sms;
  let app;

  beforeEach(() => {
    transport = h.fakeTransport();
    sms = service(transport);
    app = h.makeApp(pool, { sms });
  });

  test('failed attempt → 202, new manual_retry row by the requesting admin, audited, then sent', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'provider_error', attemptedMinutesAgo: 5 });
    const res = await retry(app, s.loans, e);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ success: true, data: { status: 'pending' } });
    await sms.drain();
    const rows = await smsRows(e);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ trigger_type: 'manual_retry', status: 'sent' });
    const [[admin]] = await pool.query('SELECT id FROM admin_users WHERE public_id = ?', [u.loans.id]);
    expect(rows[1].requested_by_admin_id).toBe(admin.id);
    expect(transport.calls).toHaveLength(1);
    const audit = await h.auditRows(pool, 'sms.retry_requested', e);
    expect(audit).toHaveLength(1);
    expect(audit[0].admin_id).toBe(admin.id);
    expect(audit[0].changes).toEqual({
      smsId: String(rows[1].id),
      previous: { status: 'failed', reason: 'provider_error' },
      acknowledgeDuplicateRisk: false,
    });
  });

  test('skipped/daily_cap may be retried once the cap allows it', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'skipped', reason: 'daily_cap' });
    expect((await retry(app, s.loans, e)).status).toBe(202);
  });

  test('the enquiry detail shows the latest SMS attempt', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'timeout', attemptedMinutesAgo: 1 });
    const res = await h.as(app, s.loans).get(`/enquiries/${e}`);
    expect(res.body.data.latestSms).toEqual({ status: 'failed', reason: 'timeout' });
    const none = await h.as(app, s.loans).get(`/enquiries/${await newEnquiry()}`);
    expect(none.body.data.latestSms).toBeNull();
  });

  test('viewer (no enquiries.update) → 403 before scope', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'provider_error' });
    const res = await retry(app, s.viewer, e);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  test('out of scope → 404 and scope.denied audit; Unassigned only for super_admin; soft-deleted → 404', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'provider_error' });
    expect((await retry(app, s.ins, e)).status).toBe(404);
    const denied = await h.auditRows(pool, 'scope.denied', e);
    expect(denied.map((d) => d.changes)).toEqual([{ operation: 'sms.retry' }]);

    const unassigned = await newEnquiry({ business: null });
    await insertSms(unassigned, { status: 'failed', reason: 'provider_error' });
    expect((await retry(app, s.loans, unassigned)).status).toBe(404);
    expect((await retry(app, s.super, unassigned)).status).toBe(202);

    const deleted = await newEnquiry({ deleted: true });
    await insertSms(deleted, { status: 'failed', reason: 'provider_error' });
    expect((await retry(app, s.super, deleted)).status).toBe(404);
  });

  test('SMS switched off in code (even with a key) → 409 SMS_DISABLED, no row added, provider never called', async () => {
    const { createSmsFromEnv } = require('../../src/modules/sms/service');
    const offTransport = h.fakeTransport();
    const off = createSmsFromEnv({ ...h.env, FAST2SMS_API_KEY: FAKE_SMS_KEY }, { pool, logger, transport: offTransport });
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'provider_error' });
    const res = await retry(h.makeApp(pool, { sms: off }), s.loans, e);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SMS_DISABLED');
    await off.drain();
    expect(await smsRows(e)).toHaveLength(1);
    expect(offTransport.calls).toHaveLength(0);
  });

  test('key not configured → 409 SMS_DISABLED', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'provider_error' });
    const res = await retry(h.makeApp(pool), s.loans, e);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SMS_DISABLED');
  });

  test('(a) a pending or sending attempt → 409 SMS_RETRY_IN_PROGRESS', async () => {
    for (const status of ['pending', 'sending']) {
      const e = await newEnquiry();
      await insertSms(e, { status: 'failed', reason: 'provider_error' });
      await insertSms(e, { status });
      const res = await retry(app, s.loans, e);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SMS_RETRY_IN_PROGRESS');
    }
  });

  test('(b) any attempt already sent → 409 SMS_ALREADY_SENT, even if a later one failed', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'sent', attemptedMinutesAgo: 30 });
    await insertSms(e, { status: 'failed', reason: 'provider_error', attemptedMinutesAgo: 5 });
    const res = await retry(app, s.loans, e);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SMS_ALREADY_SENT');
  });

  test('no attempt at all (e.g. migrated legacy enquiries) or skipped/no_api_key → 409 SMS_RETRY_NOT_ALLOWED', async () => {
    const none = await newEnquiry();
    expect((await retry(app, s.loans, none)).body.code).toBe('SMS_RETRY_NOT_ALLOWED');
    const noKey = await newEnquiry();
    await insertSms(noKey, { status: 'skipped', reason: 'no_api_key' });
    const res = await retry(app, s.loans, noKey);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SMS_RETRY_NOT_ALLOWED');
    expect(await smsRows(none)).toHaveLength(0);
  });

  test('(c) unknown outcome needs acknowledgeDuplicateRisk: true; the acknowledgement is audited', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'unknown_outcome', attemptedMinutesAgo: 10 });
    for (const body of [undefined, {}, { acknowledgeDuplicateRisk: false }]) {
      const res = await retry(app, s.loans, e, body);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SMS_OUTCOME_UNKNOWN');
    }
    const ok = await retry(app, s.loans, e, { acknowledgeDuplicateRisk: true });
    expect(ok.status).toBe(202);
    const audit = await h.auditRows(pool, 'sms.retry_requested', e);
    expect(audit[0].changes).toMatchObject({ previous: { status: 'failed', reason: 'unknown_outcome' }, acknowledgeDuplicateRisk: true });
  });

  test('(d) 3 attempts for the mobile in 24 h → 409 SMS_DAILY_LIMIT', async () => {
    const m = mobile();
    const e = await newEnquiry({ mobile: m });
    await insertSms(e, { status: 'failed', reason: 'provider_error', attemptedMinutesAgo: 50 });
    await insertSms(e, { status: 'failed', reason: 'provider_error', attemptedMinutesAgo: 40 });
    await insertSms(e, { status: 'failed', reason: 'timeout', attemptedMinutesAgo: 30 });
    const res = await retry(app, s.loans, e);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SMS_DAILY_LIMIT');
    expect(await smsRows(e)).toHaveLength(3);
  });

  test('two concurrent retries for one enquiry: one accepted, the other SMS_RETRY_IN_PROGRESS', async () => {
    const slow = h.fakeTransport(() => new Promise((r) => setTimeout(() => r({ return: true }), 200)));
    const slowSms = service(slow);
    const slowApp = h.makeApp(pool, { sms: slowSms });
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'provider_error' });
    const results = await Promise.all([retry(slowApp, s.loans, e), retry(slowApp, s.loans, e)]);
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(results.find((r) => r.status === 409).body.code).toBe('SMS_RETRY_IN_PROGRESS');
    await slowSms.drain();
    expect(slow.calls).toHaveLength(1);
  });

  test('a retry that waited for the enquiry lock sees the attempt committed meanwhile → 409, no duplicate outbox row', async () => {
    // Deterministic form of the race above: on TiDB a plain read after the lock wait would use
    // the transaction's start snapshot, miss the pending row and queue a second SMS.
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'provider_error' });
    const id = await enquiryId(e);
    const res = await h.commitWhileRequestWaits(
      pool,
      {
        lockSql: 'SELECT id FROM enquiries WHERE id = ? FOR UPDATE',
        lockParams: [id],
        writes: [["INSERT INTO sms_notifications (enquiry_id, trigger_type, status) VALUES (?, 'submission', 'pending')", [id]]],
      },
      (p) => retry(h.makeApp(p, { sms }), s.loans, e),
    );
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SMS_RETRY_IN_PROGRESS');
    expect((await smsRows(e)).map((r) => r.trigger_type)).toEqual(['submission', 'submission']);
    expect(await h.auditRows(pool, 'sms.retry_requested', e)).toHaveLength(0);
    expect(transport.calls).toHaveLength(0);
  });

  test('strict body and CSRF', async () => {
    const e = await newEnquiry();
    await insertSms(e, { status: 'failed', reason: 'provider_error' });
    expect((await retry(app, s.loans, e, { acknowledgeDuplicateRisk: 'yes' })).status).toBe(400);
    expect((await retry(app, s.loans, e, { force: true })).status).toBe(400);
    const noCsrf = await h.request(app).post(`${h.ADMIN}/enquiries/${e}/sms/retry`).set('Cookie', s.loans.cookie);
    expect(noCsrf.status).toBe(403);
    expect(await smsRows(e)).toHaveLength(1);
  });
});
