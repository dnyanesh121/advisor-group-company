'use strict';

const { loadEnv, loadLocalEnvFile } = require('./config/env');
const { createPool } = require('./config/database');
const { createLogger } = require('./lib/logger');
const { createApp } = require('./app');
const { startSessionSweeper } = require('./jobs/sessionSweeper');
const { startSmsOutboxSweeper } = require('./jobs/smsOutboxSweeper');
const { createSmsFromEnv } = require('./modules/sms/service');
const { installProcessHandlers, safeError } = require('./lib/lifecycle');

/**
 * HTTP keep-alive (engineering defaults). Node's own idle timeout is 5 s. A reverse proxy or
 * load balancer that reuses upstream connections for longer (an AWS ALB keeps idle connections
 * for 60 s by default) can then send a request on a socket Node is closing, which shows up as
 * sporadic 502s. Keeping idle sockets for 65 s, longer than the ALB default, avoids this; it is
 * harmless behind proxies that do not reuse connections (nginx's default). headersTimeout must
 * stay above keepAliveTimeout.
 */
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
const HEADERS_TIMEOUT_MS = 66_000;

/**
 * Starts the HTTP server. Fails fast if the database is unreachable.
 * Returns a stop() function for graceful shutdown and tests.
 */
async function start(env, { logger = createLogger({ level: env.LOG_LEVEL }), pool = createPool(env), sms } = {}) {
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    // The startup log should name the root cause (ECONNREFUSED, ER_ACCESS_DENIED_ERROR, ...),
    // not the 503 the deadline wrapper gives HTTP clients.
    throw err.code === 'DB_UNAVAILABLE' && err.cause ? err.cause : err;
  }
  const smsService = sms || createSmsFromEnv(env, { pool, logger });
  const app = createApp({ env, logger, pool, sms: smsService });
  const server = await new Promise((resolve) => {
    // HOST unset (development/test): all interfaces, as before. Production defaults to 127.0.0.1.
    const s = env.HOST === undefined ? app.listen(env.PORT, () => resolve(s)) : app.listen(env.PORT, env.HOST, () => resolve(s));
  });
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  const { address, port } = server.address();
  // trustProxy is logged so the deployed proxy-hop setting can be checked without diagnostics.
  logger.info({ host: address, port, trustProxy: env.TRUST_PROXY }, 'server started');
  // Two separate, independent 60 s jobs (P7, AS15). Never combined.
  const sweeper = startSessionSweeper(pool, logger);
  const smsSweeper = startSmsOutboxSweeper(smsService, logger);

  async function stop() {
    sweeper.stop();
    smsSweeper.stop();
    await new Promise((resolve) => server.close(resolve));
    await smsService.drain();
    await pool.end();
  }
  return { server, stop, sweeper, smsSweeper, sms: smsService };
}

/* istanbul ignore next -- process entry point, exercised by the start() tests */
if (require.main === module) {
  loadLocalEnvFile();
  let env;
  try {
    env = loadEnv();
  } catch (err) {
    console.error(err.message); // lists variable names only
    process.exit(1);
  }
  const logger = createLogger({ level: env.LOG_LEVEL });
  start(env, { logger })
    .then(({ stop }) => {
      // Bounded graceful shutdown on SIGTERM/SIGINT; safe logging for unexpected errors.
      installProcessHandlers({ logger, stop });
    })
    .catch((err) => {
      logger.fatal({ err: safeError(err) }, 'startup failed');
      process.exit(1);
    });
}

module.exports = { start, KEEP_ALIVE_TIMEOUT_MS, HEADERS_TIMEOUT_MS };
