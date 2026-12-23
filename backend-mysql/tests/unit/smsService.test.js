'use strict';

// Durable SMS outbox (§4.10, D5, AS7, P7) and the two background sweepers (AS15, P7).
// Database and SMS provider mocked; nothing is sent.
const { createSmsService, createSmsFromEnv } = require('../../src/modules/sms/service');
const smsRepo = require('../../src/modules/sms/repository');
const { startSessionSweeper } = require('../../src/jobs/sessionSweeper');
const { startSmsOutboxSweeper } = require('../../src/jobs/smsOutboxSweeper');
const { fakeDb, rows, ok, silentLogger } = require('./support/fakeDb');
const { FAKE_SMS_KEY } = require('../fixtures');

const MOBILE = '9876543210';

function outboxDb({ claimed = 1, got = '1', recent = 0, stuck = 0, pending = [] } = {}) {
  return fakeDb([
    ["SET status = 'sending', claimed_at", ok(claimed)],
    ["SET status = 'pending', claimed_at = NULL", ok()],
    ['SET status = ?, status_reason = ?', ok()],
    ["status_reason = 'unknown_outcome'", ok(stuck)],
    ['SET attempted_at = NOW(3)', ok()],
    ['SELECT s.id, e.mobile, e.full_name', rows({ id: 1, mobile: MOBILE, full_name: 'Ravi Kumar' })],
    ['SELECT GET_LOCK', rows({ got })],
    ['SELECT RELEASE_LOCK', rows({})],
    [/COUNT\(\*\) AS n FROM sms_notifications/, rows({ n: String(recent) })],
    ["WHERE status = 'pending' ORDER BY id LIMIT ?", rows(...pending.map((id) => ({ id })))],
  ]);
}
const finishes = (db) => db.find('SET status = ?, status_reason = ?').map((c) => c.params.slice(0, 4));

describe('dispatch', () => {
  test('a row another worker already claimed is left alone', async () => {
    const client = { send: jest.fn() };
    const db = outboxDb({ claimed: 0 });
    await expect(createSmsService({ pool: db, logger: silentLogger(), client }).dispatch(1)).resolves.toBe('not_claimed');
    expect(client.send).not.toHaveBeenCalled();
    expect(finishes(db)).toEqual([]);
  });

  test('no provider configured: the claimed row is finished as skipped with the configured reason', async () => {
    const db = outboxDb();
    const svc = createSmsService({ pool: db, logger: silentLogger(), client: null, skipReason: 'sms_disabled' });
    expect(svc.enabled).toBe(false);
    expect(svc.skipReason).toBe('sms_disabled');
    await expect(svc.dispatch(1)).resolves.toBe('skipped');
    expect(finishes(db)).toEqual([['skipped', 'sms_disabled', null, null]]);
  });

  test('the per-mobile lock is busy: the claim is released for the sweeper, nothing attempted', async () => {
    const client = { send: jest.fn() };
    const db = outboxDb({ got: '0' });
    await expect(createSmsService({ pool: db, logger: silentLogger(), client, lockWaitSeconds: 1 }).dispatch(1)).resolves.toBe('lock_timeout');
    expect(db.find('SELECT GET_LOCK')[0].params).toEqual([`sms:${MOBILE}`, 1]);
    expect(db.find("SET status = 'pending'")).toHaveLength(1);
    expect(db.find('SET attempted_at')).toHaveLength(0);
    expect(client.send).not.toHaveBeenCalled();
    expect(db.conn.release).toHaveBeenCalledTimes(1);
  });

  test('3 attempts for the mobile in 24 h: skipped/daily_cap, lock released, nothing sent', async () => {
    const client = { send: jest.fn() };
    const db = outboxDb({ recent: 3 });
    await expect(createSmsService({ pool: db, logger: silentLogger(), client }).dispatch(1)).resolves.toBe('daily_cap');
    expect(finishes(db)).toEqual([['skipped', 'daily_cap', null, null]]);
    expect(db.find('SELECT RELEASE_LOCK')[0].params).toEqual([`sms:${MOBILE}`]);
    expect(client.send).not.toHaveBeenCalled();
  });

  test('success: attempt recorded and lock released BEFORE the provider call; provider id stored', async () => {
    const db = outboxDb({ recent: 2 });
    const client = {
      send: jest.fn(async () => {
        expect(db.find('SET attempted_at')).toHaveLength(1);
        expect(db.find('SELECT RELEASE_LOCK')).toHaveLength(1);
        return { requestId: 'prov-1' };
      }),
    };
    await expect(createSmsService({ pool: db, logger: silentLogger(), client }).dispatch(1)).resolves.toBe('sent');
    expect(client.send).toHaveBeenCalledWith(MOBILE, expect.stringContaining('Ravi'));
    expect(finishes(db)).toEqual([['sent', null, 'prov-1', null]]);
  });

  test('a provider timeout is recorded as failed/timeout and logged without the mobile number', async () => {
    const logger = silentLogger();
    const err = Object.assign(new Error('Fast2SMS request timed out'), { reason: 'timeout' });
    const db = outboxDb();
    const svc = createSmsService({ pool: db, logger, client: { send: jest.fn().mockRejectedValue(err) } });
    await expect(svc.dispatch(1)).resolves.toBe('failed');
    expect(finishes(db)).toEqual([['failed', 'timeout', null, 'Fast2SMS request timed out']]);
    expect(logger.warn).toHaveBeenCalledWith({ smsId: '1', reason: 'timeout' }, 'sms send failed');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(MOBILE);
  });

  test('an unexpected error is recorded as provider_error with a fixed message (no raw text stored)', async () => {
    const db = outboxDb();
    const svc = createSmsService({ pool: db, logger: silentLogger(), client: { send: jest.fn().mockRejectedValue(new Error(`boom ${FAKE_SMS_KEY}`)) } });
    await svc.dispatch(1);
    expect(finishes(db)).toEqual([['failed', 'provider_error', null, 'Unexpected send error']]);
  });

  test('a provider error with its own reason keeps its sanitised message', async () => {
    const db = outboxDb();
    const err = Object.assign(new Error('HTTP 500'), { reason: 'http_error' });
    await createSmsService({ pool: db, logger: silentLogger(), client: { send: jest.fn().mockRejectedValue(err) } }).dispatch(1);
    expect(finishes(db)).toEqual([['failed', 'provider_error', null, 'HTTP 500']]);
  });

  test('the lock is released and the connection returned even if the cap check fails', async () => {
    const db = outboxDb();
    db.prepend([/COUNT\(\*\) AS n FROM sms_notifications/, new Error('db gone')]);
    await expect(createSmsService({ pool: db, logger: silentLogger(), client: { send: jest.fn() } }).dispatch(1)).rejects.toThrow('db gone');
    expect(db.find('SELECT RELEASE_LOCK')).toHaveLength(1);
    expect(db.conn.release).toHaveBeenCalledTimes(1);
  });
});

describe('dispatchSoon and drain (fire-and-forget after commit)', () => {
  test('errors are logged with the code only and never thrown into the request', async () => {
    const logger = silentLogger();
    const db = outboxDb();
    db.prepend(["SET status = 'sending'", Object.assign(new Error('x'), { code: 'ECONNRESET' })]);
    const svc = createSmsService({ pool: db, logger, client: null });
    const p = svc.dispatchSoon(5);
    await svc.drain();
    await expect(p).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith({ smsId: '5', code: 'ECONNRESET' }, 'sms dispatch error');
  });

  test('drain waits for every in-flight dispatch', async () => {
    let release;
    const db = outboxDb();
    db.prepend(["SET status = 'sending'", () => new Promise((r) => (release = () => r(ok(1))))]);
    const svc = createSmsService({ pool: db, logger: silentLogger(), client: null });
    svc.dispatchSoon(1);
    let drained = false;
    const d = svc.drain().then(() => (drained = true));
    await new Promise((r) => setImmediate(r));
    expect(drained).toBe(false);
    release();
    await d;
    expect(finishes(db)).toEqual([['skipped', 'no_api_key', null, null]]);
  });
});

describe('sweep (AS7, P7)', () => {
  test('stuck "sending" rows are failed as unknown_outcome first, then pending rows are processed', async () => {
    const logger = silentLogger();
    const db = outboxDb({ stuck: 2, pending: [7, 8] });
    const svc = createSmsService({ pool: db, logger, client: null });
    await expect(svc.sweep()).resolves.toEqual({ stuck: 2, processed: 2 });
    expect(db.find("status_reason = 'unknown_outcome'")[0].params).toEqual([300]);
    expect(db.find("WHERE status = 'pending' ORDER BY id")[0].params).toEqual([50]);
    expect(db.find("SET status = 'sending'").map((c) => c.params)).toEqual([[7], [8]]);
    expect(logger.warn).toHaveBeenCalledWith({ stuck: 2 }, 'sms sweeper: sending rows marked failed/unknown_outcome');
  });

  test('one failing row does not stop the batch', async () => {
    const logger = silentLogger();
    const db = outboxDb({ pending: [7, 8] });
    db.prepend(["SET status = 'sending'", Object.assign(new Error('x'), { code: 'E1' }), { once: true }]);
    await expect(createSmsService({ pool: db, logger, client: null }).sweep()).resolves.toEqual({ stuck: 0, processed: 2 });
    expect(logger.warn).toHaveBeenCalledWith({ smsId: '7', code: 'E1' }, 'sms sweeper: dispatch error');
    expect(finishes(db)).toHaveLength(1);
  });

  test('nothing stuck: no warning', async () => {
    const logger = silentLogger();
    await createSmsService({ pool: outboxDb(), logger, client: null }).sweep();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('createSmsFromEnv', () => {
  const deps = { pool: {}, logger: silentLogger() };
  test('master switch off: nothing can be sent even with a key; reason sms_disabled', () => {
    const svc = createSmsFromEnv({ FAST2SMS_API_KEY: FAKE_SMS_KEY }, { ...deps, sendingEnabled: false });
    expect([svc.enabled, svc.skipReason]).toEqual([false, 'sms_disabled']);
  });
  test('the shipped default is switched off', () => {
    expect(createSmsFromEnv({ FAST2SMS_API_KEY: FAKE_SMS_KEY }, deps).enabled).toBe(false);
  });
  test('switched on with a key: enabled', () => {
    const svc = createSmsFromEnv({ FAST2SMS_API_KEY: FAKE_SMS_KEY }, { ...deps, sendingEnabled: true, transport: jest.fn() });
    expect([svc.enabled, svc.skipReason]).toEqual([true, null]);
  });
  test('switched on without a key: reason no_api_key', () => {
    const svc = createSmsFromEnv({}, { ...deps, sendingEnabled: true });
    expect([svc.enabled, svc.skipReason]).toEqual([false, 'no_api_key']);
  });
});

describe('outbox repository guards', () => {
  test('status changes only apply to a row in the expected state', async () => {
    const db = outboxDb();
    await smsRepo.finish(db, 3, { status: 'sent' });
    await smsRepo.releaseClaim(db, 3);
    expect(db.calls.map((c) => c.sql.includes("AND status = 'sending'"))).toEqual([true, true]);
  });
  test('the 24-hour cap counts sending, sent and failed attempts for the mobile', async () => {
    const db = outboxDb({ recent: 2 });
    await expect(smsRepo.countRecentAttempts(db, MOBILE)).resolves.toBe(2);
    expect(db.calls[0].sql).toContain("s.status IN ('sending', 'sent', 'failed')");
    expect(db.calls[0].sql).toContain('INTERVAL 24 HOUR');
  });
  test('an enabled outbox row is pending with no completion time', async () => {
    const db = fakeDb([['INSERT INTO sms_notifications', ok(1, 9)]]);
    await expect(smsRepo.insertOutboxRow(db, { enquiryId: 1, trigger: 'submission', enabled: true })).resolves.toBe(9);
    expect(db.calls[0].params).toEqual([1, 'submission', null, 'pending', null]);
    expect(db.calls[0].sql).toContain('NULL)');
  });
});

describe('background sweepers (AS15, P7: two separate jobs)', () => {
  test('session sweeper: logs only when sessions were ended', async () => {
    const logger = silentLogger();
    const results = [ok(3), ok(0)];
    const db = fakeDb([['UPDATE admin_sessions SET revoked_at', () => results.shift()]]);
    const job = startSessionSweeper(db, logger, { intervalMs: 3_600_000 });
    await job.tick();
    await job.tick();
    job.stop();
    expect(logger.info.mock.calls).toEqual([[{ ended: 3 }, 'session sweeper: expired sessions ended']]);
  });

  test('session sweeper: a failure is logged by code and the next tick runs again', async () => {
    const logger = silentLogger();
    const db = fakeDb([['UPDATE admin_sessions', Object.assign(new Error('x'), { code: 'ETIMEDOUT' })]]);
    const job = startSessionSweeper(db, logger, { intervalMs: 3_600_000 });
    await job.tick();
    await job.tick();
    job.stop();
    expect(logger.warn.mock.calls).toEqual([
      [{ code: 'ETIMEDOUT' }, 'session sweeper failed'],
      [{ code: 'ETIMEDOUT' }, 'session sweeper failed'],
    ]);
  });

  test('session sweeper: a tick while the previous one still runs is skipped', async () => {
    let finish;
    const db = fakeDb([['UPDATE admin_sessions', () => new Promise((r) => (finish = () => r(ok(0))))]]);
    const job = startSessionSweeper(db, silentLogger(), { intervalMs: 3_600_000 });
    const first = job.tick();
    await job.tick();
    finish();
    await first;
    job.stop();
    expect(db.calls).toHaveLength(1);
  });

  test('session sweeper runs on its own timer, which does not keep the process alive', () => {
    jest.useFakeTimers();
    try {
      const db = fakeDb([['UPDATE admin_sessions', ok(0)]]);
      const job = startSessionSweeper(db, silentLogger(), { intervalMs: 1000 });
      jest.advanceTimersByTime(3000);
      expect(db.calls).toHaveLength(1); // later ticks skipped while the first awaits the (fake) DB
      job.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  test('SMS outbox sweeper: calls sweep, logs failures by code, skips overlapping ticks', async () => {
    const logger = silentLogger();
    let finish;
    const sms = {
      sweep: jest
        .fn()
        .mockImplementationOnce(() => new Promise((r) => (finish = r)))
        .mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'E2' })),
    };
    const job = startSmsOutboxSweeper(sms, logger, { intervalMs: 3_600_000 });
    const first = job.tick();
    await job.tick(); // skipped: first still running
    finish();
    await first;
    await job.tick();
    job.stop();
    expect(sms.sweep).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith({ code: 'E2' }, 'sms outbox sweeper failed');
  });
});
