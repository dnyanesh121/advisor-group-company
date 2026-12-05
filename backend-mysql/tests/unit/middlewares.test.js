'use strict';

const { requestId } = require('../../src/middlewares/requestId');
const { errorHandler } = require('../../src/middlewares/errorHandler');
const { AppError } = require('../../src/lib/errors');

function mockRes() {
  const res = { headers: {}, statusCode: 200 };
  res.set = (k, v) => ((res.headers[k] = v), res);
  res.status = (c) => ((res.statusCode = c), res);
  res.json = (b) => ((res.body = b), res);
  return res;
}

describe('requestId', () => {
  const run = (incoming) => {
    const req = { get: () => incoming };
    const res = mockRes();
    const next = jest.fn();
    requestId()(req, res, next);
    expect(next).toHaveBeenCalled();
    return { req, res };
  };

  test('keeps a valid incoming id', () => {
    const id = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
    expect(run(id.toUpperCase()).req.id).toBe(id);
  });

  test('replaces missing or malformed ids', () => {
    for (const bad of [undefined, 'abc', '<script>']) {
      const { req, res } = run(bad);
      expect(req.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.headers['X-Request-Id']).toBe(req.id);
    }
  });
});

describe('errorHandler', () => {
  const logger = { error: jest.fn() };
  const handle = (err) => {
    const res = mockRes();
    errorHandler(logger)(err, { id: 'r1' }, res, () => {});
    return res;
  };

  test('malformed JSON -> 400', () => {
    expect(handle({ type: 'entity.parse.failed' })).toMatchObject({ statusCode: 400, body: { success: false } });
  });

  test('oversized body -> 413', () => {
    expect(handle({ type: 'entity.too.large' }).statusCode).toBe(413);
  });

  test('exposed AppError keeps status, code and message', () => {
    const res = handle(new AppError(409, 'ASSIGNEE_SCOPE_CONFLICT', 'Conflict'));
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ success: false, message: 'Conflict', code: 'ASSIGNEE_SCOPE_CONFLICT', requestId: 'r1' });
  });

  test('unexpected errors -> generic 500 without internals', () => {
    const err = new Error('ER_ACCESS_DENIED for user x at host y');
    const res = handle(err);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('ER_ACCESS_DENIED');
    expect(res.body.message).toBe('Internal server error');
    expect(logger.error).toHaveBeenCalled();
  });

  test('non-exposed AppError is treated as internal', () => {
    expect(handle(new AppError(400, 'X', 'secret detail', { expose: false })).statusCode).toBe(500);
  });

  test('handles a null error safely', () => {
    expect(handle(null).statusCode).toBe(500);
  });
});
