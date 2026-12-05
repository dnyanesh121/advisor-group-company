'use strict';

const express = require('express');
const { validate, z, pagination, isoDate } = require('../../lib/validation');
const { requirePermission } = require('../../middlewares/session');
const { listAudit } = require('./repository');

const query = z
  .object({
    ...pagination,
    action: z.string().regex(/^[a-z_]+\.[a-z_]+$/).max(50).optional(),
    entityType: z.string().regex(/^[a-z_]+$/).max(50).optional(),
    entityId: z.string().max(36).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .strict();

function auditRouter({ pool }) {
  const router = express.Router();
  router.get('/audit-logs', requirePermission('audit.read'), validate({ query }), async (req, res) => {
    const q = req.valid.query;
    const { total, items } = await listAudit(pool, q);
    res.json({ success: true, data: items, meta: { page: q.page, limit: q.limit, total } });
  });
  return router;
}

module.exports = { auditRouter };
