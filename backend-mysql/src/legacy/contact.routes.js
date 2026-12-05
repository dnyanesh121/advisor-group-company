'use strict';

const express = require('express');

/**
 * Legacy contract. GET /api/contact ALWAYS returns 401 (C9, AS10): no data, no counts,
 * no hint of record existence, and no authenticated mode, even with a valid admin
 * session. Listing is only via the scoped admin API. POST /api/contact arrives in Phase 4.
 */
function legacyContactRouter() {
  const router = express.Router();
  router.get('/api/contact', (req, res) => {
    res.status(401).json({ success: false, message: 'Authentication required' });
  });
  return router;
}

module.exports = { legacyContactRouter };
