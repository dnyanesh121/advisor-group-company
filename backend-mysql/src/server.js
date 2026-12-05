'use strict';

const { loadEnv, loadLocalEnvFile } = require('./config/env');
const { createPool } = require('./config/database');
const { createLogger } = require('./lib/logger');
const { createApp } = require('./app');
const { startSessionSweeper } = require('./jobs/sessionSweeper');
const { startSmsOutboxSweeper } = require('./jobs/smsOutboxSweeper');
const { createSmsFromEnv } = require('./modules/sms/service');

/**
 * Starts the HTTP server. Fails fast if the database is unreachable.
 * Returns a stop() function for graceful shutdown and tests.
 */
async function start(env, { logger = createLogger({ level: env.LOG_LEVEL }), pool = createPool(env), sms } = {}) {
  await pool.query('SELECT 1');
  const smsService = sms || createSmsFromEnv(env, { pool, logger });
  const app = createApp({ env, logger, pool, sms: smsService });
  const server = await new Promise((resolve) => {
    const s = app.listen(env.PORT, () => resolve(s));
  });
  logger.info({ port: server.address().port }, 'server started');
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
      const shutdown = (signal) => {
        logger.info({ signal }, 'shutting down');
        stop().then(() => process.exit(0), () => process.exit(1));
      };
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    })
    .catch((err) => {
      logger.fatal({ code: err && err.code }, 'startup failed');
      process.exit(1);
    });
}

module.exports = { start };
