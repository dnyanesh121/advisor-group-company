'use strict';

const express = require('express');
const { validate, z, pagination, isoDate } = require('../../lib/validation');
const { requirePermission } = require('../../middlewares/session');
const { listAudit } = require('./repository');
const { RANGE_ORDER_MESSAGE } = require('../../lib/dateRange');

const query = z
  .object({
    ...pagination,
    action: z.string().regex(/^[a-z_]+\.[a-z_]+$/).max(50).optional(),
    entityType: z.string().regex(/^[a-z_]+$/).max(50).optional(),
    entityId: z.string().max(36).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .strict()
  // Audit bounds are plain instants (repository: created_at >= from, <= to). Reversed → 400 (B10).
  .refine((q) => !q.from || !q.to || new Date(q.from).getTime() <= new Date(q.to).getTime(), {
    message: RANGE_ORDER_MESSAGE,
    path: ['from'],
  });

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
