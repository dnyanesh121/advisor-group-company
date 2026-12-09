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

/**
 * Validates params, query and body with strict zod schemas (unknown fields rejected,
 * preventing mass assignment). Parsed values are placed on req.valid.
 */
function validate(schemas) {
  return (req, res, next) => {
    req.valid = req.valid || {};
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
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

module.exports = { validate, validationErrorBody, UNKNOWN_FIELD_MESSAGE, z, uuid, slug, email, personName, pagination, isoDate };
