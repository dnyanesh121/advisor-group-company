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

  test('logs class, code and frames only: never the message or raw stack', () => {
    logger.error.mockClear();
    const err = new Error("Duplicate entry 'customer@example.com' for key 'uk_x'; mobile 9876543210");
    err.code = 'ER_DUP_ENTRY';
    err.sql = "INSERT INTO enquiries (full_name) VALUES ('Ravi Kumar')";
    handle(err);
    expect(logger.error).toHaveBeenCalledTimes(1);
    const [obj, msg] = logger.error.mock.calls[0];
    expect(msg).toBe('unhandled error');
    expect(obj.reqId).toBe('r1');
    expect(Object.keys(obj.err).sort()).toEqual(['code', 'errorClass', 'frames']);
    expect(obj.err).toMatchObject({ errorClass: 'Error', code: 'ER_DUP_ENTRY' });
    expect(obj.err.frames.length).toBeGreaterThan(0);
    const logged = JSON.stringify(obj);
    for (const pii of ['customer@example.com', '9876543210', 'Ravi Kumar', 'Duplicate entry', 'INSERT INTO']) {
      expect(logged).not.toContain(pii);
    }
  });

  test('a thrown non-Error value is logged by type only', () => {
    logger.error.mockClear();
    expect(handle('customer@example.com').statusCode).toBe(500);
    expect(logger.error.mock.calls[0][0]).toEqual({ reqId: 'r1', err: { valueType: 'string' } });
  });
});
