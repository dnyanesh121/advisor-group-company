'use strict';

const { ENQUIRY_LIMITS, codePointLength } = require('../config/limits');
const { BATCH_SIZE } = require('./constants');
const { assertSource } = require('./source');

const TEXT_FIELDS = Object.freeze(['name', 'email', 'interest', 'subject', 'message']);
const DEFAULT_LIMITS = Object.freeze({
  name: [ENQUIRY_LIMITS.name],
  email: [ENQUIRY_LIMITS.email],
  subject: [ENQUIRY_LIMITS.subject],
  message: [ENQUIRY_LIMITS.message],
});
const PERCENTILES = Object.freeze({ p50: 0.5, p90: 0.9, p95: 0.95, p99: 0.99, p999: 0.999 });

/** Nearest-rank percentile over a length → count histogram. */
function percentile(hist, total, p) {
  const rank = Math.max(1, Math.ceil(p * total));
  let seen = 0;
  for (const [len, n] of [...hist].sort((a, b) => a[0] - b[0])) {
    seen += n;
    if (seen >= rank) return len;
  }
  /* istanbul ignore next -- unreachable: rank <= total */
  return null;
}

/**
 * Field-length measurement for AS1 / E13: AGGREGATES ONLY.
 *
 * Output per field: how many values are present, missing, blank or not text; max; percentiles;
 * and how many exceed each candidate limit. Lengths are code points of the trimmed value (what
 * the load stores). Mobile is summarised as valid/invalid/missing counts. No record ids, no
 * values and no per-record output of any kind.
 *
 * Phase 5A: run against synthetic records only. Measuring the real legacy data is E13 and
 * needs separate authorization.
 */
async function measureFieldLengths(source, { since = null, candidates = {} } = {}) {
  assertSource(source);
  const limits = {};
  for (const f of TEXT_FIELDS) {
    limits[f] = [...new Set([...(DEFAULT_LIMITS[f] || []), ...(candidates[f] || [])])].sort((a, b) => a - b);
  }
  const stats = Object.fromEntries(TEXT_FIELDS.map((f) => [f, { hist: new Map(), present: 0, missing: 0, blank: 0, notText: 0 }]));
  const mobile = { valid: 0, invalid: 0, missing: 0 };
  let records = 0;

  try {
    for await (const batch of source.batches({ since, batchSize: BATCH_SIZE })) {
      for (const doc of batch) {
        records += 1;
        for (const f of TEXT_FIELDS) {
          const s = stats[f];
          const v = doc[f];
          if (v === undefined || v === null) s.missing += 1;
          else if (typeof v !== 'string') s.notText += 1;
          else if (v.trim() === '') s.blank += 1;
          else {
            s.present += 1;
            const len = codePointLength(v.trim());
            s.hist.set(len, (s.hist.get(len) || 0) + 1);
          }
        }
        const m = doc.mobile;
        if (m === undefined || m === null || m === '') mobile.missing += 1;
        else if (typeof m === 'string' && /^[0-9]{10}$/.test(m)) mobile.valid += 1;
        else mobile.invalid += 1;
      }
    }
  } finally {
    await source.close();
  }

  const fields = {};
  for (const f of TEXT_FIELDS) {
    const { hist, present, missing, blank, notText } = stats[f];
    const lengths = [...hist.keys()];
    fields[f] = {
      present,
      missing,
      blank,
      notText,
      max: present ? Math.max(...lengths) : null,
      percentiles: Object.fromEntries(Object.entries(PERCENTILES).map(([k, p]) => [k, present ? percentile(hist, present, p) : null])),
      above: Object.fromEntries(limits[f].map((limit) => [String(limit), [...hist].filter(([len]) => len > limit).reduce((a, [, n]) => a + n, 0)])),
    };
  }
  return {
    tool: 'measure-field-lengths',
    source: source.name,
    since: since ? since.toISOString() : null,
    records,
    provisionalLimits: { ...ENQUIRY_LIMITS },
    fields,
    mobile,
  };
}

module.exports = { measureFieldLengths, percentile, TEXT_FIELDS };
