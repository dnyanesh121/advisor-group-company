'use strict';

// Finding B4: database work has a deadline; a timed-out connection is destroyed, never reused.
const { withConnection, withTransaction, databaseUnavailable, DB_DEADLINE_MS } = require('../../src/lib/db');
const { createPool } = require('../../src/config/database');
const { errorHandler } = require('../../src/middlewares/errorHandler');
const { AppError } = require('../../src/lib/errors');

function fakeConn(overrides = {}) {
  return {
    query: jest.fn().mockResolvedValue([[{ ok: 1 }], []]),
    beginTransaction: jest.fn().mockResolvedValue(),
    commit: jest.fn().mockResolvedValue(),
    rollback: jest.fn().mockResolvedValue(),
    release: jest.fn(),
    destroy: jest.fn(),
    ...overrides,
  };
}
const never = () => new Promise(() => {});

describe('withConnection deadline (B4)', () => {
  test('the default deadline stays below the website (15 s) and nginx (60 s) timeouts', () => {
    expect(DB_DEADLINE_MS).toBe(8000);
  });

  test('normal work: result returned, connection released, not destroyed', async () => {
    const conn = fakeConn();
    const pool = { getConnection: jest.fn().mockResolvedValue(conn) };
    await expect(withConnection(pool, (c) => c.query('SELECT 1'))).resolves.toEqual([[{ ok: 1 }], []]);
    expect(conn.release).toHaveBeenCalledTimes(1);
    expect(conn.destroy).not.toHaveBeenCalled();
  });

  test('a query that never answers → 503 DB_UNAVAILABLE at the deadline; the connection is destroyed, not released', async () => {
    const conn = fakeConn({ query: jest.fn(never) });
    const pool = { getConnection: jest.fn().mockResolvedValue(conn), dbDeadlineMs: 30 };
    const t0 = Date.now();
    const err = await withConnection(pool, (c) => c.query('SELECT 1')).catch((e) => e);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 503, code: 'DB_UNAVAILABLE', expose: true });
    expect(err.cause.code).toBe('DB_DEADLINE');
    expect(conn.destroy).toHaveBeenCalledTimes(1);
    expect(conn.release).not.toHaveBeenCalled();
  });

  test('an explicit deadlineMs overrides the pool default', async () => {
    const conn = fakeConn({ query: jest.fn(never) });
    const pool = { getConnection: jest.fn().mockResolvedValue(conn), dbDeadlineMs: 60_000 };
    await expect(withConnection(pool, (c) => c.query('x'), { deadlineMs: 20 })).rejects.toMatchObject({ code: 'DB_UNAVAILABLE' });
  });

  test('no free connection before the deadline → 503; a connection that arrives later is released unused', async () => {
    let hand;
    const pool = { getConnection: jest.fn(() => new Promise((r) => { hand = r; })), dbDeadlineMs: 20 };
    const fn = jest.fn();
    await expect(withConnection(pool, fn)).rejects.toMatchObject({ status: 503, code: 'DB_UNAVAILABLE' });
    const late = fakeConn();
    hand(late);
    await new Promise((r) => setImmediate(r));
    expect(fn).not.toHaveBeenCalled();
    expect(late.release).toHaveBeenCalledTimes(1);
    expect(late.destroy).not.toHaveBeenCalled();
  });

  test('connection-level driver errors (refused, lost, fatal) → 503 with the driver code kept as cause', async () => {
    for (const e of [
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }),
      Object.assign(new Error('some fatal'), { code: 'X', fatal: true }),
    ]) {
      const pool = { getConnection: jest.fn().mockRejectedValue(e) };
      const err = await withConnection(pool, jest.fn()).catch((x) => x);
      expect(err).toMatchObject({ status: 503, code: 'DB_UNAVAILABLE' });
      expect(err.cause).toBe(e);
    }
  });

  test('ordinary SQL errors and AppErrors pass through unchanged (still 500 / their own status)', async () => {
    const sqlErr = Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
    const pool = { getConnection: jest.fn().mockResolvedValue(fakeConn({ query: jest.fn().mockRejectedValue(sqlErr) })) };
    await expect(withConnection(pool, (c) => c.query('x'))).rejects.toBe(sqlErr);
    const appErr = new AppError(404, 'NOT_FOUND', 'Not found');
    await expect(withConnection(pool, () => Promise.reject(appErr))).rejects.toBe(appErr);
    await expect(withConnection(pool, () => Promise.reject(null))).rejects.toBeNull();
  });
});

describe('withTransaction deadline (B4)', () => {
  test('a COMMIT that never answers → 503 and the connection is destroyed (server rolls back what was not committed)', async () => {
    const conn = fakeConn({ commit: jest.fn(never) });
    const pool = { getConnection: jest.fn().mockResolvedValue(conn), dbDeadlineMs: 20 };
    await expect(withTransaction(pool, async (c) => c.query('INSERT ...'))).rejects.toMatchObject({ status: 503 });
    expect(conn.destroy).toHaveBeenCalled();
    expect(conn.release).not.toHaveBeenCalled();
  });

  test('a statement that hangs inside the transaction → 503 before any COMMIT is sent', async () => {
    const conn = fakeConn({ query: jest.fn(never) });
    const pool = { getConnection: jest.fn().mockResolvedValue(conn), dbDeadlineMs: 20 };
    await expect(withTransaction(pool, (c) => c.query('INSERT ...'))).rejects.toMatchObject({ code: 'DB_UNAVAILABLE' });
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.destroy).toHaveBeenCalled();
  });
});

describe('createPool wraps pool.query with the deadline (B4)', () => {
  const env = { DB_HOST: 'db.example.com', DB_PORT: 3306, DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd', DB_SSL: false, DB_POOL_MAX: 10 };

  test('pool.query runs on a pooled connection within the deadline; connect timeout is 5 s', async () => {
    const conn = fakeConn();
    const fakePool = { on: jest.fn(), getConnection: jest.fn().mockResolvedValue(conn), query: jest.fn() };
    const mysql = { createPool: jest.fn().mockReturnValue(fakePool) };
    const pool = createPool(env, { mysql, deadlineMs: 1234 });
    expect(mysql.createPool.mock.calls[0][0]).toMatchObject({ connectTimeout: 5000 });
    expect(pool.dbDeadlineMs).toBe(1234);
    await expect(pool.query('SELECT ?', [1])).resolves.toEqual([[{ ok: 1 }], []]);
    expect(conn.query).toHaveBeenCalledWith('SELECT ?', [1]);
    expect(conn.release).toHaveBeenCalled();
    expect(createPool(env, { mysql }).dbDeadlineMs).toBe(DB_DEADLINE_MS);
  });

  test('a hung pool.query rejects with 503 at the deadline', async () => {
    const conn = fakeConn({ query: jest.fn(never) });
    const fakePool = { on: jest.fn(), getConnection: jest.fn().mockResolvedValue(conn) };
    const pool = createPool(env, { mysql: { createPool: () => fakePool }, deadlineMs: 20 });
    await expect(pool.query('SELECT 1')).rejects.toMatchObject({ status: 503, code: 'DB_UNAVAILABLE' });
    expect(conn.destroy).toHaveBeenCalled();
  });
});

describe('error handler for controlled 5xx (B4)', () => {
  test('503 DB_UNAVAILABLE: safe JSON body, warning logged with codes only', () => {
    const logger = { warn: jest.fn(), error: jest.fn() };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const err = databaseUnavailable(Object.assign(new Error('secret SQL value'), { code: 'ECONNREFUSED' }));
    errorHandler(logger)(err, { id: 'r1' }, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Service temporarily unavailable. Please try again shortly.', code: 'DB_UNAVAILABLE', requestId: 'r1' });
    expect(logger.warn).toHaveBeenCalledWith({ reqId: 'r1', code: 'DB_UNAVAILABLE', cause: 'ECONNREFUSED' }, expect.any(String));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
  });

  test('a 5xx AppError without a cause is logged too; 4xx AppErrors are not', () => {
    const logger = { warn: jest.fn(), error: jest.fn() };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    errorHandler(logger)(new AppError(503, 'X', 'x'), { id: 'r2' }, res, jest.fn());
    expect(logger.warn).toHaveBeenCalledWith({ reqId: 'r2', code: 'X', cause: undefined }, expect.any(String));
    errorHandler(logger)(new AppError(404, 'NOT_FOUND', 'n'), { id: 'r3' }, res, jest.fn());
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('late completion and startup (B4)', () => {
  test('work that finishes after the deadline: the destroyed connection is not released back to the pool', async () => {
    let finish;
    const conn = fakeConn({ query: jest.fn(() => new Promise((resolve) => { finish = resolve; })) });
    const pool = { getConnection: jest.fn().mockResolvedValue(conn), dbDeadlineMs: 20 };
    const err = await withConnection(pool, (c) => c.query('SELECT 1')).catch((e) => e);
    expect(err.code).toBe('DB_UNAVAILABLE');
    finish([[], []]);
    await new Promise((r) => setImmediate(r));
    expect(conn.destroy).toHaveBeenCalledTimes(1);
    expect(conn.release).not.toHaveBeenCalled();
  });

  test('server start: the startup check reports the driver cause, or the error itself when there is none', async () => {
    const { start } = require('../../src/server');
    const { loadEnv } = require('../../src/config/env');
    const env = loadEnv({ DB_HOST: 'db.local', DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd', LOG_LEVEL: 'silent' });
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => logger };
    const failing = (err) => ({ query: jest.fn().mockRejectedValue(err), end: jest.fn() });
    const cause = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    await expect(start(env, { logger, pool: failing(databaseUnavailable(cause)) })).rejects.toBe(cause);
    const noCause = databaseUnavailable(undefined);
    await expect(start(env, { logger, pool: failing(noCause) })).rejects.toBe(noCause);
    const sqlError = Object.assign(new Error('denied'), { code: 'ER_ACCESS_DENIED_ERROR' });
    await expect(start(env, { logger, pool: failing(sqlError) })).rejects.toBe(sqlError);
  });
});
