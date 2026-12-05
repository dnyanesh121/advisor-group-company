'use strict';

const { randomUUID } = require('node:crypto');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Accept a well-formed incoming X-Request-Id, otherwise generate one. */
function requestId() {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    req.id = incoming && UUID_RE.test(incoming) ? incoming.toLowerCase() : randomUUID();
    res.set('X-Request-Id', req.id);
    next();
  };
}

module.exports = { requestId, UUID_RE };
