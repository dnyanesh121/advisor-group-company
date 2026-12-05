'use strict';

const { z } = require('zod');
const { flag } = require('../lib/db');
const { MigrationError } = require('./errors');
const { LEGACY_ID } = require('./mapping');

/**
 * Per-record decisions (AS13). Every failed record blocks the load until it has one.
 * The file references records by legacy id only and must never contain customer data.
 *
 *   { "version": 1, "decisions": [
 *       { "legacyId": "<24 hex>", "action": "keep_unassigned" },
 *       { "legacyId": "<24 hex>", "action": "map_business", "business": "loans" },
 *       { "legacyId": "<24 hex>", "action": "exclude", "reference": "ticket-123" } ] }
 *
 * keep_unassigned / map_business resolve an unknown interest only. exclude leaves the
 * record out of the load; it is counted in the reconciliation as an explicit exclusion.
 */
const schema = z
  .object({
    version: z.literal(1),
    decisions: z
      .array(
        z
          .object({
            legacyId: z.string().regex(LEGACY_ID),
            action: z.enum(['exclude', 'keep_unassigned', 'map_business']),
            business: z.string().min(1).max(50).optional(),
            reference: z.string().max(100).optional(),
          })
          .strict(),
      )
      .max(100_000),
  })
  .strict();

function parseDecisions(input, businesses) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    // Paths only (e.g. decisions.3.action), never values.
    const where = parsed.error.issues.map((i) => i.path.join('.') || '(root)').join(', ');
    throw new MigrationError('INVALID_DECISIONS', `Decisions file is invalid at: ${where}`);
  }
  const bySlug = new Map(businesses.filter((b) => flag(b.is_active)).map((b) => [b.slug, b]));
  const map = new Map();
  parsed.data.decisions.forEach((d, i) => {
    if (map.has(d.legacyId)) throw new MigrationError('INVALID_DECISIONS', `Duplicate decision at decisions.${i}`);
    if (d.action === 'map_business') {
      const business = bySlug.get(d.business);
      if (!business) throw new MigrationError('INVALID_DECISIONS', `Unknown or inactive business at decisions.${i}`);
      map.set(d.legacyId, { action: d.action, businessId: business.id });
    } else {
      if (d.business !== undefined) throw new MigrationError('INVALID_DECISIONS', `Unexpected business at decisions.${i}`);
      map.set(d.legacyId, { action: d.action });
    }
  });
  return map;
}

/**
 * Applies a decision to a mapped record. Returns the outcome:
 *   load      — valid (possibly after the decision)
 *   exclude   — explicitly excluded by decision
 *   failed    — still has problems
 * and how the decision was used: applied | not_needed | insufficient | null (no decision).
 */
function resolve(mapped, decision) {
  if (!decision) return { outcome: mapped.problems.length ? 'failed' : 'load', use: null };
  if (decision.action === 'exclude') return { outcome: 'exclude', use: 'applied' };
  if (mapped.problems.length === 0) return { outcome: 'load', use: 'not_needed' };
  if (mapped.problems.every((p) => p.field === 'interest' && p.code === 'unknown')) {
    mapped.row.business_id = decision.action === 'map_business' ? decision.businessId : null;
    mapped.problems = [];
    return { outcome: 'load', use: 'applied' };
  }
  return { outcome: 'failed', use: 'insufficient' };
}

module.exports = { parseDecisions, resolve };
