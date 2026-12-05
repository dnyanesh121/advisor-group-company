'use strict';

const { EventEmitter } = require('node:events');
const { SHUTDOWN_TIMEOUT_MS, safeError, installProcessHandlers } = require('../../src/lib/lifecycle');

function fakeLogger() {
  const entries = [];
  const log = (level) => (obj, msg) => entries.push({ level, obj, msg });
  return { entries, info: log('info'), warn: log('warn'), error: log('error'), fatal: log('fatal') };
}

/** Lets queued promise callbacks run (works with fake timers too). */
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

function setup({ stop = jest.fn().mockResolvedValue(), timeoutMs } = {}) {
  const proc = new EventEmitter();
  const logger = fakeLogger();
  const exit = jest.fn();
  const handlers = installProcessHandlers({ logger, stop, proc, exit, timeoutMs });
  return { proc, logger, exit, stop, handlers };
}

afterEach(() => {
  jest.useRealTimers();
});

describe('safeError', () => {
  test('keeps name, code and stack frames but never the message', () => {
    const err = new Error("Duplicate entry 'customer@example.com' for key 'uk_x'");
    err.code = 'ER_DUP_ENTRY';
    const out = safeError(err);
    expect(out.errorClass).toBe('Error');
    expect(out.code).toBe('ER_DUP_ENTRY');
    expect(out.frames.length).toBeGreaterThan(0);
    expect(out.frames.every((f) => f.startsWith('at '))).toBe(true);
    expect(JSON.stringify(out)).not.toContain('customer@example.com');
    expect(JSON.stringify(out)).not.toContain('Duplicate entry');
  });

  test('uses a null code and no frames when absent', () => {
    const err = new TypeError('secret value 9876543210');
    err.stack = undefined;
    expect(safeError(err)).toEqual({ errorClass: 'TypeError', code: null, frames: [] });
  });

  test('a message containing fake "at" lines can never become frames', () => {
    const err = new Error("Duplicate entry 'x'\n    at customer@example.com (/tmp/9876543210.js:1:1)\n    at /home/Ravi Kumar:2:3");
    const out = safeError(err);
    const text = JSON.stringify(out);
    for (const pii of ['customer@example.com', '9876543210', 'Ravi Kumar', 'Duplicate entry']) expect(text).not.toContain(pii);
    expect(out.frames.length).toBeGreaterThan(0); // the real frames survive
  });

  test('keeps frames when the message was set after the error was created (mysql2 style)', () => {
    const err = new Error();
    err.message = "Duplicate entry 'customer@example.com' for key 'uk_x'";
    err.code = 'ER_DUP_ENTRY';
    const out = safeError(err);
    expect(out.frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(out)).not.toContain('customer@example.com');
  });

  test('drops stack lines that are not real code locations', () => {
    const err = new Error('m');
    err.stack = [
      'Error: m',
      '    at handler (/app/src/x.js:10:5)',
      '    at /app/src/y.js:1:2',
      '    at fn (node:internal/process/task_queues:95:5)',
      '    at fn (file:///app/z.mjs:3:4)',
      '    at fn (C:\\app\\w.js:7:8)',
      '    at new Promise (<anonymous>)',
      '    at customer@example.com',
      '    not a frame 9876543210',
    ].join('\n');
    expect(safeError(err).frames).toEqual([
      'at handler (/app/src/x.js:10:5)',
      'at /app/src/y.js:1:2',
      'at fn (node:internal/process/task_queues:95:5)',
      'at fn (file:///app/z.mjs:3:4)',
      'at fn (C:\\app\\w.js:7:8)',
    ]);
  });

  test('handles an empty or non-string message', () => {
    const empty = new Error();
    expect(safeError(empty).frames.length).toBeGreaterThan(0);
    const odd = new Error('x');
    odd.message = { email: 'customer@example.com' };
    const out = safeError(odd);
    expect(out.frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(out)).not.toContain('customer@example.com');
  });

  test('caps the number of frames at 30', () => {
    const err = new Error('m');
    err.stack = ['Error: m', ...Array.from({ length: 50 }, (_, i) => `    at f${i} (/app/a.js:${i + 1}:1)`)].join('\n');
    expect(safeError(err).frames).toHaveLength(30);
  });

  test('keeps class and code only when they look like identifiers', () => {
    const odd = new Error('m');
    odd.name = 'Customer Ravi 9876543210';
    odd.code = 'customer@example.com has a duplicate';
    expect(safeError(odd)).toMatchObject({ errorClass: 'Error', code: null });
    const numeric = new Error('m');
    numeric.code = 1062;
    expect(safeError(numeric).code).toBe(1062);
    const objectCode = new Error('m');
    objectCode.code = { email: 'a@b.example' };
    expect(safeError(objectCode).code).toBeNull();
    const nameless = new Error('m');
    nameless.name = undefined;
    expect(safeError(nameless).errorClass).toBe('Error');
  });

  test('reports only the type of non-Error values', () => {
    expect(safeError('mobile 9876543210')).toEqual({ valueType: 'string' });
    expect(safeError({ email: 'a@b.example' })).toEqual({ valueType: 'object' });
    expect(safeError(null)).toEqual({ valueType: 'null' });
    expect(safeError(undefined)).toEqual({ valueType: 'undefined' });
  });
});

describe('installProcessHandlers', () => {
  test('default timeout is 10 seconds', () => {
    expect(SHUTDOWN_TIMEOUT_MS).toBe(10_000);
  });

  test.each(['SIGTERM', 'SIGINT'])('%s stops gracefully and exits 0', async (signal) => {
    const { proc, logger, exit, stop, handlers } = setup();
    proc.emit(signal, signal);
    expect(handlers.isShuttingDown()).toBe(true);
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(logger.entries.map((e) => e.msg)).toEqual(['shutting down', 'shutdown complete']);
    expect(logger.entries[0].obj).toEqual({ reason: signal, timeoutMs: SHUTDOWN_TIMEOUT_MS });
  });

  test('forces exit 1 when stop() does not finish within the timeout', async () => {
    jest.useFakeTimers();
    const { proc, logger, exit } = setup({ stop: () => new Promise(() => {}), timeoutMs: 500 });
    proc.emit('SIGTERM', 'SIGTERM');
    await flush();
    jest.advanceTimersByTime(499);
    expect(exit).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.entries.some((e) => e.level === 'error' && e.msg === 'graceful shutdown timed out; forcing exit')).toBe(true);
  });

  test('clears the timeout after a successful stop', async () => {
    jest.useFakeTimers();
    const { proc, exit } = setup({ timeoutMs: 500 });
    proc.emit('SIGTERM', 'SIGTERM');
    await flush();
    expect(exit).toHaveBeenCalledWith(0);
    jest.advanceTimersByTime(10_000);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  test('exits 1 and logs safely when stop() fails', async () => {
    jest.useFakeTimers();
    const err = new Error('pool end failed for user@example.com');
    const { proc, logger, exit } = setup({ stop: jest.fn().mockRejectedValue(err), timeoutMs: 500 });
    proc.emit('SIGINT', 'SIGINT');
    await flush();
    expect(exit).toHaveBeenCalledWith(1);
    jest.advanceTimersByTime(10_000);
    expect(exit).toHaveBeenCalledTimes(1);
    const failed = logger.entries.find((e) => e.msg === 'shutdown failed');
    expect(failed.level).toBe('error');
    expect(JSON.stringify(logger.entries)).not.toContain('user@example.com');
  });

  test('a second signal does not start a second shutdown', async () => {
    let finish;
    const stop = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
    const { proc, logger, exit } = setup({ stop });
    proc.emit('SIGTERM', 'SIGTERM');
    await flush();
    proc.emit('SIGINT', 'SIGINT');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(logger.entries.some((e) => e.level === 'warn' && e.msg === 'shutdown already in progress')).toBe(true);
    finish();
    await flush();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  test('uncaughtException is logged without its message, then shuts down with exit 1', async () => {
    const { proc, logger, exit, stop } = setup();
    const err = new Error('boom with mobile 9876543210');
    err.code = 'E_TEST';
    proc.emit('uncaughtException', err);
    await flush();
    const fatal = logger.entries.find((e) => e.level === 'fatal');
    expect(fatal.msg).toBe('unexpected process error');
    expect(fatal.obj.kind).toBe('uncaughtException');
    expect(fatal.obj.err).toMatchObject({ errorClass: 'Error', code: 'E_TEST' });
    expect(JSON.stringify(logger.entries)).not.toContain('9876543210');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  test('unhandledRejection with a non-Error reason logs only its type, then exits 1', async () => {
    const { proc, logger, exit } = setup();
    proc.emit('unhandledRejection', 'customer@example.com', Promise.resolve());
    await flush();
    const fatal = logger.entries.find((e) => e.level === 'fatal');
    expect(fatal.obj).toEqual({ kind: 'unhandledRejection', err: { valueType: 'string' } });
    expect(JSON.stringify(logger.entries)).not.toContain('customer@example.com');
    expect(exit).toHaveBeenCalledWith(1);
  });

  test('an error during a signal shutdown raises the final exit code to 1', async () => {
    let finish;
    const stop = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
    const { proc, exit } = setup({ stop });
    proc.emit('SIGTERM', 'SIGTERM');
    await flush();
    proc.emit('uncaughtException', new Error('late'));
    finish();
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  test('detach removes every handler', () => {
    const { proc, handlers } = setup();
    expect(proc.listenerCount('SIGTERM')).toBe(1);
    handlers.detach();
    for (const event of ['SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection']) {
      expect(proc.listenerCount(event)).toBe(0);
    }
  });

  test('attaches to the real process by default, and detach removes the handlers', () => {
    const before = process.listenerCount('SIGTERM');
    const handlers = installProcessHandlers({ logger: fakeLogger(), stop: jest.fn() });
    expect(process.listenerCount('SIGTERM')).toBe(before + 1);
    handlers.detach();
    expect(process.listenerCount('SIGTERM')).toBe(before);
  });

  test('defaults to proc.exit and the default timeout', async () => {
    const proc = new EventEmitter();
    proc.exit = jest.fn();
    const logger = fakeLogger();
    const handlers = installProcessHandlers({ logger, stop: jest.fn(), proc });
    proc.emit('SIGTERM', 'SIGTERM');
    await flush();
    expect(logger.entries[0].obj.timeoutMs).toBe(SHUTDOWN_TIMEOUT_MS);
    expect(proc.exit).toHaveBeenCalledWith(0);
    handlers.detach();
  });
});
