'use strict';

const express = require('express');
const helmet = require('helmet');
const { requestId } = require('./middlewares/requestId');
const { httpLogger } = require('./middlewares/httpLogger');
const { notFound } = require('./middlewares/notFound');
const { errorHandler } = require('./middlewares/errorHandler');

/**
 * Builds the Express app. Routers for the legacy contract (POST /api/contact,
 * GET /api/contact -> 401) and the admin API are added in later phases.
 */
function createApp({ env, logger, pool }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(requestId());
  app.use(httpLogger(logger));
  app.use(helmet());

  // Same text as the legacy backend.
  app.get('/', (req, res) => {
    res.type('text/plain').send('Backend Running');
  });

  // Health check for the host. Never reveals error details.
  app.get('/healthz', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch (err) {
      logger.warn({ reqId: req.id, code: err && err.code }, 'health check: database unavailable');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}

module.exports = { createApp };
