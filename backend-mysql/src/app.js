'use strict';

const express = require('express');
const helmet = require('helmet');
const { requestId } = require('./middlewares/requestId');
const { httpLogger } = require('./middlewares/httpLogger');
const { mountProxyDiagnostics } = require('./middlewares/proxyDiagnostics');
const { notFound } = require('./middlewares/notFound');
const { errorHandler } = require('./middlewares/errorHandler');
const { legacyContactRouter } = require('./legacy/contact.routes');
const { adminRouter } = require('./routes/admin');
const { publicRouter } = require('./routes/public');
const { createSmsFromEnv } = require('./modules/sms/service');

/**
 * Upper bound for the database check in GET /health. The pool waits for a free connection
 * without a limit, so without this a hung database or an exhausted pool would make the health
 * check hang until the proxy's timeout instead of answering 503 promptly.
 */
const HEALTH_DB_TIMEOUT_MS = 3000;

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('health check timed out'), { code: 'HEALTH_TIMEOUT' })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Builds the Express app. `sms` is the outbox service; when omitted it is built from
 * configuration (FAST2SMS_API_KEY). Tests always pass one with a fake transport.
 */
function createApp({ env, logger, pool, sms = createSmsFromEnv(env, { pool, logger }), healthTimeoutMs = HEALTH_DB_TIMEOUT_MS }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(requestId());
  app.use(httpLogger(logger));
  mountProxyDiagnostics(app, { env, logger }); // TEMPORARY (P2-02); off unless PROXY_DIAGNOSTICS=true
  // JSON API only: the strictest content security policy (design §5.3).
  // JSON/CSV API: nothing may be loaded, framed or submitted. useDefaults:false keeps helmet from
  // merging its website directives (script-src 'self', style-src https: ...) into this policy (A3).
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"], frameAncestors: ["'none'"] },
      },
      frameguard: { action: 'deny' },
    }),
  );

  // Same text as the legacy backend (BL9).
  app.get('/', (req, res) => {
    res.type('text/plain').send('Backend Running');
  });

  // Health check (design §4.3). Never reveals error details.
  app.get('/health', async (req, res) => {
    try {
      await withTimeout(pool.query('SELECT 1'), healthTimeoutMs);
      res.json({ status: 'ok', db: 'ok' });
    } catch (err) {
      logger.warn({ reqId: req.id, code: err && err.code }, 'health check: database unavailable');
      res.status(503).json({ status: 'error', db: 'unavailable' });
    }
  });

  app.use(publicRouter({ env, pool, logger, sms }));
  app.use(legacyContactRouter());
  app.use('/api/v1/admin', adminRouter({ env, pool, logger, sms }));

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}

module.exports = { createApp, HEALTH_DB_TIMEOUT_MS };
