'use strict';

const express = require('express');
const { validate, z, uuid, slug, pagination, isoDate } = require('../../lib/validation');
const { isOrderedRange, RANGE_ORDER_MESSAGE } = require('../../lib/dateRange');
const { requirePermission } = require('../../middlewares/session');
const { csvExportLimiter } = require('../../middlewares/rateLimiters');
const { auditContext } = require('../audit/repository');
const { AppError } = require('../../lib/errors');
const repo = require('./repository');
const service = require('./service');
const { exportEnquiries } = require('./export');

const STATUS = z.enum(['new', 'in_progress', 'closed', 'spam']);
const idParams = z.object({ id: uuid }).strict();

const filterFields = {
  status: STATUS.optional(),
  business: z.union([z.literal('unassigned'), slug]).optional(),
  assignedTo: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(['createdAt:desc', 'createdAt:asc']).default('createdAt:desc'),
};
// A reversed range (from after to) is refused with 400 instead of silently matching nothing (B10).
const orderedRange = [isOrderedRange, { message: RANGE_ORDER_MESSAGE, path: ['from'] }];
const listQuery = z.object({ ...pagination, ...filterFields }).strict().refine(...orderedRange);
// Export: the list filters without pagination (§4.12).
const exportQuery = z.object(filterFields).strict().refine(...orderedRange);

const patchBody = z
  .object({
    statusCode: STATUS.optional(),
    assignedAdminId: uuid.nullable().optional(),
    businessSlug: slug.nullable().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'At least one field is required' });

const noteBody = z.object({ note: z.string().trim().min(1).max(2000) }).strict();
const retryBody = z.object({ acknowledgeDuplicateRisk: z.boolean().optional() }).strict();

function enquiriesRouter({ pool, sms, logger }) {
  const router = express.Router();
  const exportLimiter = csvExportLimiter();

  // Registered before /enquiries/:id. Permission → validation → 10 exports / hour / user.
  router.get(
    '/enquiries/export',
    requirePermission('enquiries.export'),
    validate({ query: exportQuery }),
    exportLimiter,
    async (req, res) => {
      await exportEnquiries(pool, { ctx: auditContext(req), scope: req.scope, filters: req.valid.query, res, logger });
    },
  );

  router.get('/enquiries', requirePermission('enquiries.read'), validate({ query: listQuery }), async (req, res) => {
    const q = req.valid.query;
    const { total, items } = await repo.listEnquiries(pool, req.scope, q);
    res.json({ success: true, data: items, meta: { page: q.page, limit: q.limit, total } });
  });

  router.get('/enquiries/:id', requirePermission('enquiries.read'), validate({ params: idParams }), async (req, res) => {
    const data = await service.getEnquiry(pool, { ctx: auditContext(req), scope: req.scope, publicId: req.valid.params.id });
    res.json({ success: true, data });
  });

  // Permission first (403), then scope (404) — design §4.6.2.
  router.patch('/enquiries/:id', validate({ params: idParams, body: patchBody }), async (req, res) => {
    const body = req.valid.body;
    const needs = [];
    if ('statusCode' in body || 'assignedAdminId' in body) needs.push('enquiries.update');
    if ('businessSlug' in body) needs.push('enquiries.classify');
    if (!needs.every((p) => req.permissions.has(p))) throw new AppError(403, 'FORBIDDEN', 'Insufficient permissions');
    const data = await service.updateEnquiry(pool, { ctx: auditContext(req), scope: req.scope, publicId: req.valid.params.id, changes: body });
    res.json({ success: true, data });
  });

  router.delete('/enquiries/:id', requirePermission('enquiries.delete'), validate({ params: idParams }), async (req, res) => {
    await service.softDelete(pool, { ctx: auditContext(req), scope: req.scope, publicId: req.valid.params.id });
    res.json({ success: true });
  });

  router.get('/enquiries/:id/notes', requirePermission('enquiries.read'), validate({ params: idParams }), async (req, res) => {
    const data = await service.listNotes(pool, { ctx: auditContext(req), scope: req.scope, publicId: req.valid.params.id });
    res.json({ success: true, data });
  });

  router.post(
    '/enquiries/:id/notes',
    requirePermission('enquiries.update'),
    validate({ params: idParams, body: noteBody }),
    async (req, res) => {
      const data = await service.addNote(pool, { ctx: auditContext(req), scope: req.scope, publicId: req.valid.params.id, note: req.valid.body.note });
      res.status(201).json({ success: true, data });
    },
  );

  // Manual SMS retry (§4.10, AS7): permission first (403), then scope (404).
  router.post(
    '/enquiries/:id/sms/retry',
    requirePermission('enquiries.update'),
    validate({ params: idParams, body: retryBody }),
    async (req, res) => {
      const { smsId } = await service.requestSmsRetry(pool, {
        ctx: auditContext(req),
        scope: req.scope,
        publicId: req.valid.params.id,
        acknowledgeDuplicateRisk: req.valid.body.acknowledgeDuplicateRisk,
        smsEnabled: sms.enabled,
      });
      res.status(202).json({ success: true, data: { status: 'pending' } });
      sms.dispatchSoon(smsId);
    },
  );

  return router;
}

module.exports = { enquiriesRouter };
