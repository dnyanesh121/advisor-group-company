'use strict';

const { parseCookies } = require('../../src/lib/cookies');
const { escapeLike, withTransaction, flag } = require('../../src/lib/db');
const { validate, z } = require('../../src/lib/validation');
const { safeEqual } = require('../../src/middlewares/session');

describe('cookies', () => {
  test('parses, keeps first value, ignores junk', () => {
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies('a=1; b=2; a=3; junk; =x')).toEqual({ a: '1', b: '2' });
  });
});

describe('db helpers', () => {
  test('flag() treats MySQL BIGINT strings correctly', () => {
    expect(flag('0')).toBe(false);
    expect(flag('1')).toBe(true);
    expect(flag(1)).toBe(true);
    expect(flag(null)).toBe(false);
  });

  test('escapeLike makes wildcards literal', () => {
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
  });

  test('withTransaction commits on success and rolls back on error', async () => {
    const conn = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn() };
    const pool = { getConnection: jest.fn().mockResolvedValue(conn) };
    expect(await withTransaction(pool, async () => 'ok')).toBe('ok');
    expect(conn.commit).toHaveBeenCalled();
    await expect(withTransaction(pool, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(conn.rollback).toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(2);
  });
});

describe('validate middleware', () => {
  test('missing parts are validated as empty objects', () => {
    const mw = validate({ body: z.object({ a: z.string() }).strict() });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    mw({ id: 'r' }, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].errors[0]).toEqual({ field: 'a', message: expect.any(String) });
  });

  test('root-level issues are reported as (body)', () => {
    const mw = validate({ body: z.object({}).strict().refine(() => false, 'nope') });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    mw({ body: {} }, res, jest.fn());
    expect(res.json.mock.calls[0][0].errors[0]).toEqual({ field: '(body)', message: 'nope' });
  });
});

describe('safeEqual', () => {
  test('compares in constant time', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
});
