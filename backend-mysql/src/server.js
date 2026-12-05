'use strict';

const { loadEnv, loadLocalEnvFile } = require('./config/env');
const { createPool } = require('./config/database');
const { createLogger } = require('./lib/logger');
const { createApp } = require('./app');
const { startSessionSweeper } = require('./jobs/sessionSweeper');

/**
 * Starts the HTTP server. Fails fast if the database is unreachable.
 * Returns a stop() function for graceful shutdown and tests.
 */
async function start(env, { logger = createLogger({ level: env.LOG_LEVEL }), pool = createPool(env) } = {}) {
  await pool.query('SELECT 1');
  const app = createApp({ env, logger, pool });
  const server = await new Promise((resolve) => {
    const s = app.listen(env.PORT, () => resolve(s));
  });
  logger.info({ port: server.address().port }, 'server started');
  const sweeper = startSessionSweeper(pool, logger);

  async function stop() {
    sweeper.stop();
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
  return { server, stop, sweeper };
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
