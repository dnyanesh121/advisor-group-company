'use strict';

const express = require('express');
const { validate, z, uuid, slug, email, personName } = require('../../lib/validation');
const { requirePermission } = require('../../middlewares/session');
const { auditContext } = require('../audit/repository');
const { listEligibleAssignees } = require('./eligibility');
const service = require('./service');

const ROLE = z.enum(['super_admin', 'admin', 'viewer']);
const idParams = z.object({ id: uuid }).strict();
const createBody = z
  .object({
    email,
    name: personName,
    role: ROLE,
    temporaryPassword: z.string().min(1).max(128),
    businesses: z.array(slug).max(50).default([]),
  })
  .strict();
const patchBody = z
  .object({ name: personName.optional(), role: ROLE.optional(), isActive: z.boolean().optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'At least one field is required' });
const grantsBody = z.object({ businesses: z.array(slug).max(50) }).strict();
const assigneesQuery = z.object({ business: z.union([z.literal('unassigned'), slug]) }).strict();

function usersRouter({ pool }) {
  const router = express.Router();
  const manage = requirePermission('users.manage');

  router.get('/users', manage, async (req, res) => {
    res.json({ success: true, data: await service.listUsers(pool) });
  });

  router.post('/users', manage, validate({ body: createBody }), async (req, res) => {
    const b = req.valid.body;
    const data = await service.createUser(pool, {
      ctx: auditContext(req),
      email: b.email,
      name: b.name,
      role: b.role,
      password: b.temporaryPassword,
      businesses: b.businesses,
    });
    res.status(201).json({ success: true, data });
  });

  router.get('/users/:id', manage, validate({ params: idParams }), async (req, res) => {
    res.json({ success: true, data: await service.getUser(pool, req.valid.params.id) });
  });

  router.patch('/users/:id', manage, validate({ params: idParams, body: patchBody }), async (req, res) => {
    const data = await service.updateUser(pool, {
      ctx: auditContext(req),
      actorPublicId: req.admin.publicId,
      publicId: req.valid.params.id,
      changes: req.valid.body,
    });
    res.json({ success: true, data });
  });

  // DELETE = deactivate + revoke sessions (never a hard delete).
  router.delete('/users/:id', manage, validate({ params: idParams }), async (req, res) => {
    const data = await service.updateUser(pool, {
      ctx: auditContext(req),
      actorPublicId: req.admin.publicId,
      publicId: req.valid.params.id,
      changes: { isActive: false },
    });
    res.json({ success: true, data });
  });

  router.put('/users/:id/businesses', manage, validate({ params: idParams, body: grantsBody }), async (req, res) => {
    const data = await service.setGrants(pool, { ctx: auditContext(req), publicId: req.valid.params.id, businesses: req.valid.body.businesses });
    res.json({ success: true, data });
  });

  /**
   * GET /api/v1/admin/assignees?business=<slug|unassigned> (AS14): only id and name.
   * Business outside the caller's scope → empty. unassigned → super_admin callers only.
   */
  router.get('/assignees', requirePermission('enquiries.update'), validate({ query: assigneesQuery }), async (req, res) => {
    const { business } = req.valid.query;
    let businessId;
    if (business === 'unassigned') {
      if (!req.scope.all) return res.json({ success: true, data: [] });
      businessId = null;
    } else {
      const b = req.scope.businesses.find((x) => x.slug === business);
      if (!b) return res.json({ success: true, data: [] });
      businessId = b.id;
    }
    return res.json({ success: true, data: await listEligibleAssignees(pool, businessId) });
  });

  return router;
}

module.exports = { usersRouter };
