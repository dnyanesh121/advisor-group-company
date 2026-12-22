'use strict';

const { AppError } = require('../lib/errors');
const { safeError } = require('../lib/lifecycle');

/**
 * Final error handler. Responses never contain stack traces, SQL, or internal
 * messages. Shape keeps the legacy contract: { success: false, message }.
 */
function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, message: 'Invalid JSON body', requestId: req.id });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ success: false, message: 'Request body too large', requestId: req.id });
    }
    if (err instanceof AppError && err.expose) {
      // 5xx answers we chose (e.g. 503 DB_UNAVAILABLE) are still incidents: log the code and
      // the underlying driver code, never the message of the cause (it can contain SQL values).
      if (err.status >= 500) {
        logger.warn({ reqId: req.id, code: err.code, cause: err.cause && err.cause.code }, 'request failed: service unavailable');
      }
      const body = { success: false, message: err.message, code: err.code, requestId: req.id };
      if (err.errors) body.errors = err.errors;
      return res.status(err.status).json(body);
    }
    // Never the raw message or stack: they can contain customer data or SQL values.
    logger.error({ reqId: req.id, err: safeError(err) }, 'unhandled error');
    return res.status(500).json({ success: false, message: 'Internal server error', requestId: req.id });
  };
}

module.exports = { errorHandler };
