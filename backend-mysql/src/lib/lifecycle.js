'use strict';

/**
 * Process lifecycle for the API entry point (src/server.js):
 * - SIGTERM / SIGINT: graceful shutdown, exit code 0.
 * - uncaughtException / unhandledRejection: logged safely, then graceful shutdown, exit code 1.
 * - Every shutdown is bounded: if stop() has not finished after SHUTDOWN_TIMEOUT_MS the
 *   process is forced to exit with code 1, so a stuck request or connection can never keep
 *   a stopping server alive (a process manager such as systemd should allow more time
 *   than this before it sends SIGKILL).
 */
const SHUTDOWN_TIMEOUT_MS = 10_000;

const MAX_FRAMES = 30;
const SAFE_TOKEN = /^[A-Za-z0-9_$.-]{1,64}$/;

/**
 * A V8 stack frame that points at code: "at fn (/path/file.js:1:2)", "at /path/file.js:1:2",
 * "at fn (node:internal/x:1:2)", "at fn (file:///x.js:1:2)", "at fn (C:\\x.js:1:2)".
 * Frames without a location (e.g. "at new Promise (<anonymous>)") are dropped.
 */
const FRAME = /^at (?:[^()\n]* \()?(?:node:|file:\/\/|\/|[A-Za-z]:\\)[^()\n]*:\d+:\d+\)?$/;

/**
 * Stack frames only, never the message. When the message occurs in the stack, everything up
 * to its end is cut off first, so a message that itself contains "\n    at …" lines can never
 * be mistaken for frames. Each kept line must also look like a real frame with a code
 * location. (mysql2 sets the message after creating its error, so its stack header has no
 * message; its frames are still kept.)
 */
function stackFrames(err) {
  const stack = typeof err.stack === 'string' ? err.stack : '';
  const message = typeof err.message === 'string' ? err.message : '';
  const at = message ? stack.indexOf(message) : -1;
  const rest = at >= 0 ? stack.slice(at + message.length) : stack;
  return rest
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .map((line) => line.trim())
    .filter((line) => FRAME.test(line))
    .slice(0, MAX_FRAMES);
}

/**
 * A loggable summary of an error that never includes its message: messages can carry
 * customer data or SQL values (for example a MySQL "Duplicate entry '…'" error).
 * Only the error class, its code and the stack frames (file and line) are kept, and class
 * and code only when they look like identifiers. The class is logged as `errorClass`
 * because the logger redacts every `name` field as personal data.
 */
function safeError(err) {
  if (!(err instanceof Error)) return { valueType: err === null ? 'null' : typeof err };
  const errorClass = typeof err.name === 'string' && SAFE_TOKEN.test(err.name) ? err.name : 'Error';
  const code = (typeof err.code === 'string' && SAFE_TOKEN.test(err.code)) || Number.isInteger(err.code) ? err.code : null;
  return { errorClass, code, frames: stackFrames(err) };
}

/**
 * Installs the signal and error handlers. `stop` is the async function returned by start().
 * `proc`, `exit` and `timeoutMs` are injectable for tests.
 */
function installProcessHandlers({ logger, stop, proc = process, exit = (code) => proc.exit(code), timeoutMs = SHUTDOWN_TIMEOUT_MS }) {
  let shuttingDown = false;
  let exitCode = 0;

  function shutdown(reason, code) {
    exitCode = Math.max(exitCode, code);
    if (shuttingDown) {
      logger.warn({ reason }, 'shutdown already in progress');
      return;
    }
    shuttingDown = true;
    logger.info({ reason, timeoutMs }, 'shutting down');
    const timer = setTimeout(() => {
      logger.error({ timeoutMs }, 'graceful shutdown timed out; forcing exit');
      exit(1);
    }, timeoutMs);
    Promise.resolve()
      .then(stop)
      .then(
        () => {
          clearTimeout(timer);
          logger.info({ exitCode }, 'shutdown complete');
          exit(exitCode);
        },
        (err) => {
          clearTimeout(timer);
          logger.error({ err: safeError(err) }, 'shutdown failed');
          exit(1);
        },
      );
  }

  const onSignal = (signal) => shutdown(signal, 0);
  const onUncaught = (err) => {
    logger.fatal({ kind: 'uncaughtException', err: safeError(err) }, 'unexpected process error');
    shutdown('uncaughtException', 1);
  };
  const onRejection = (reason) => {
    logger.fatal({ kind: 'unhandledRejection', err: safeError(reason) }, 'unexpected process error');
    shutdown('unhandledRejection', 1);
  };

  proc.on('SIGTERM', onSignal);
  proc.on('SIGINT', onSignal);
  proc.on('uncaughtException', onUncaught);
  proc.on('unhandledRejection', onRejection);

  return {
    shutdown,
    isShuttingDown: () => shuttingDown,
    detach() {
      proc.off('SIGTERM', onSignal);
      proc.off('SIGINT', onSignal);
      proc.off('uncaughtException', onUncaught);
      proc.off('unhandledRejection', onRejection);
    },
  };
}

module.exports = { SHUTDOWN_TIMEOUT_MS, safeError, installProcessHandlers };
