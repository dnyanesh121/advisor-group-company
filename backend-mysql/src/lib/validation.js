'use strict';

const { z } = require('zod');

/**
 * Fixed message for unexpected fields. zod's own message ("Unrecognized key: ...") repeats
 * the client-supplied key names, so they are never sent back (security hardening 8.1).
 */
const UNKNOWN_FIELD_MESSAGE = 'Unknown field';

/** 400 body per design §4.8: { success:false, message:"Validation failed", errors:[{field,message}] } */
function validationErrorBody(issues, requestId) {
  return {
    success: false,
    message: 'Validation failed',
    errors: issues.map((i) => ({
      field: i.path.join('.') || '(body)',
      message: i.code === 'unrecognized_keys' ? UNKNOWN_FIELD_MESSAGE : i.message,
    })),
    requestId,
  };
}

/** Keys that zod's .strict() does not report but that must never reach application code. */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Path of the first forbidden own key (at any depth), or null. JSON.parse keeps "__proto__" as an own key. */
function forbiddenKeyPath(value, path = [], depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 20) return null;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return [...path, key];
    const inner = forbiddenKeyPath(value[key], [...path, key], depth + 1);
    if (inner) return inner;
  }
  return null;
}

/**
 * Validates params, query and body with strict zod schemas (unknown fields rejected,
 * preventing mass assignment). Parsed values are placed on req.valid. A "__proto__",
 * "constructor" or "prototype" key anywhere is an unknown field too: zod's .strict()
 * silently drops "__proto__", so it is checked here first.
 */
function validate(schemas) {
  return (req, res, next) => {
    req.valid = req.valid || {};
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const bad = forbiddenKeyPath(req[part]);
      if (bad) {
        const issue = { code: 'unrecognized_keys', path: bad.slice(0, -1), message: UNKNOWN_FIELD_MESSAGE };
        return res.status(400).json(validationErrorBody([issue], req.id));
      }
      const result = schemas[part].safeParse(req[part] === undefined ? {} : req[part]);
      if (!result.success) return res.status(400).json(validationErrorBody(result.error.issues, req.id));
      req.valid[part] = result.data;
    }
    return next();
  };
}

const uuid = z.uuid({ message: 'Must be a UUID' });
const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Invalid slug').max(50);
const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Invalid email' }));
// Names: trimmed, non-empty, no control characters.
const personName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Control characters are not allowed');
const pagination = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};
const isoDate = z.iso.datetime({ offset: true }).or(z.iso.date());

module.exports = { forbiddenKeyPath, validate, validationErrorBody, UNKNOWN_FIELD_MESSAGE, z, uuid, slug, email, personName, pagination, isoDate };
