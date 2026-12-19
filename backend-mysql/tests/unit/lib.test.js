'use strict';

const { parseCookies } = require('../../src/lib/cookies');
const { escapeLike, withTransaction, flag } = require('../../src/lib/db');
const { validate, z, UNKNOWN_FIELD_MESSAGE } = require('../../src/lib/validation');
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

  test('unknown keys (root and nested) get a fixed message; the key names are never echoed (8.1)', () => {
    const schema = z.object({ a: z.object({ b: z.string() }).strict() }).strict();
    const mw = validate({ body: schema });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    mw({ id: 'r', body: { a: { b: 'ok', '"><img src=x onerror=alert(1)>': 1 }, '<script>x</script>': 2 } }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    const body = res.json.mock.calls[0][0];
    expect(body.errors).toEqual([
      { field: 'a', message: UNKNOWN_FIELD_MESSAGE },
      { field: '(body)', message: UNKNOWN_FIELD_MESSAGE },
    ]);
    expect(UNKNOWN_FIELD_MESSAGE).toBe('Unknown field');
    expect(JSON.stringify(body)).not.toMatch(/script|onerror|img/);
  });

  test('other validation messages are unchanged', () => {
    const mw = validate({ body: z.object({ a: z.string() }).strict() });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    mw({ id: 'r', body: { a: 5 } }, res, jest.fn());
    expect(res.json.mock.calls[0][0].errors[0].message).not.toBe(UNKNOWN_FIELD_MESSAGE);
  });
});

describe('safeEqual', () => {
  test('compares in constant time', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
});

describe('validate: prototype keys are unknown fields', () => {
  const { forbiddenKeyPath, validate, z: zod } = require('../../src/lib/validation');

  test('forbiddenKeyPath finds __proto__, constructor and prototype at any depth', () => {
    expect(forbiddenKeyPath(JSON.parse('{"a":1,"__proto__":{"x":1}}'))).toEqual(['__proto__']);
    expect(forbiddenKeyPath({ a: { b: [{ constructor: 1 }] } })).toEqual(['a', 'b', '0', 'constructor']);
    expect(forbiddenKeyPath({ prototype: 1 })).toEqual(['prototype']);
    expect(forbiddenKeyPath({ a: 1, b: { c: 'constructor' } })).toBeNull();
    expect(forbiddenKeyPath(null)).toBeNull();
    expect(forbiddenKeyPath('text')).toBeNull();
    let deep = { __proto__x: 1 };
    for (let i = 0; i < 30; i += 1) deep = { n: deep };
    expect(forbiddenKeyPath(deep)).toBeNull();
  });

  test('validate answers 400 "Unknown field" without echoing the key', () => {
    const mw = validate({ body: zod.object({ a: zod.number() }).strict() });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    mw({ id: 'r1', body: JSON.parse('{"a":1,"__proto__":{"isAdmin":true}}') }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false, message: 'Validation failed', errors: [{ field: '(body)', message: 'Unknown field' }], requestId: 'r1',
    });
    mw({ id: 'r2', body: { a: 1 } }, res, next);
    expect(next).toHaveBeenCalled();
  });
});
