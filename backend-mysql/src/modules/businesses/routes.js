'use strict';

const express = require('express');
const { validate, z, slug } = require('../../lib/validation');
const { requirePermission } = require('../../middlewares/session');
const { AppError } = require('../../lib/errors');
const { withTransaction } = require('../../lib/db');
const { recordAudit, auditContext } = require('../audit/repository');

const businessName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Control characters are not allowed');
const createBody = z
  .object({ slug, name: businessName, sortOrder: z.number().int().min(0).max(65535).default(0), isActive: z.boolean().default(true) })
  .strict();
const patchBody = z
  .object({ name: businessName.optional(), sortOrder: z.number().int().min(0).max(65535).optional(), isActive: z.boolean().optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'At least one field is required' });
const slugParams = z.object({ slug }).strict();

function serialize(b) {
  return { slug: b.slug, name: b.name, isActive: Boolean(b.is_active), sortOrder: b.sort_order };
}

/**
 * forUpdate: a locking (current) read, inside a transaction. Single table, plain FOR UPDATE
 * (the application account holds UPDATE on businesses). After waiting for a concurrent change
 * to the same business it sees the committed values; a plain read on TiDB would return the
 * transaction's start snapshot and audit a stale "from" value or overwrite the other change.
 */
async function fetchBySlug(db, s, { forUpdate = false } = {}) {
  const [[b]] = await db.query(
    `SELECT id, slug, name, is_active, sort_order FROM businesses WHERE slug = ?${forUpdate ? ' FOR UPDATE' : ''}`,
    [s],
  );
  return b || null;
}

function duplicate(err) {
  if (err && err.code === 'ER_DUP_ENTRY') return new AppError(409, 'BUSINESS_EXISTS', 'A business with this slug or name already exists');
  return err;
}

/**
 * Businesses. Renaming is allowed (PC1 rejected); a name used by the frontend form
 * must only be changed together with an approved matching frontend change (AS4).
 */
function businessesRouter({ pool }) {
  const router = express.Router();

  // super_admin: all businesses; others: granted only.
  router.get('/businesses', async (req, res) => {
    const ids = req.scope.businessIds;
    if (!ids.length) return res.json({ success: true, data: [] });
    const [rows] = await pool.query(
      'SELECT id, slug, name, is_active, sort_order FROM businesses WHERE id IN (?) ORDER BY sort_order, id',
      [ids],
    );
    return res.json({ success: true, data: rows.map(serialize) });
  });

  router.post('/businesses', requirePermission('businesses.manage'), validate({ body: createBody }), async (req, res) => {
    const b = req.valid.body;
    const data = await withTransaction(pool, async (conn) => {
      await conn.query('INSERT INTO businesses (slug, name, sort_order, is_active) VALUES (?, ?, ?, ?)', [b.slug, b.name, b.sortOrder, b.isActive]).catch((e) => {
        throw duplicate(e);
      });
      await recordAudit(conn, { ...auditContext(req), action: 'business.created', entityType: 'business', entityId: b.slug });
      return serialize(await fetchBySlug(conn, b.slug));
    });
    res.status(201).json({ success: true, data });
  });

  router.patch('/businesses/:slug', requirePermission('businesses.manage'), validate({ params: slugParams, body: patchBody }), async (req, res) => {
    const changes = req.valid.body;
    const data = await withTransaction(pool, async (conn) => {
      const current = await fetchBySlug(conn, req.valid.params.slug, { forUpdate: true });
      if (!current) throw new AppError(404, 'NOT_FOUND', 'Business not found');
      const sets = [];
      const params = [];
      const audit = {};
      if (changes.name !== undefined && changes.name !== current.name) {
        sets.push('name = ?'), params.push(changes.name), (audit.name = { from: current.name, to: changes.name });
      }
      if (changes.sortOrder !== undefined && changes.sortOrder !== current.sort_order) {
        sets.push('sort_order = ?'), params.push(changes.sortOrder), (audit.sortOrder = { from: current.sort_order, to: changes.sortOrder });
      }
      if (changes.isActive !== undefined && changes.isActive !== Boolean(current.is_active)) {
        sets.push('is_active = ?'), params.push(changes.isActive), (audit.isActive = { from: Boolean(current.is_active), to: changes.isActive });
      }
      if (sets.length) {
        await conn.query(`UPDATE businesses SET ${sets.join(', ')} WHERE id = ?`, [...params, current.id]).catch((e) => {
          throw duplicate(e);
        });
        await recordAudit(conn, { ...auditContext(req), action: 'business.updated', entityType: 'business', entityId: current.slug, changes: audit });
      }
      return serialize(await fetchBySlug(conn, current.slug, { forUpdate: true }));
    });
    res.json({ success: true, data });
  });

  return router;
}

module.exports = { businessesRouter, duplicate };
