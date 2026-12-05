'use strict';

const { MigrationError } = require('./errors');

/**
 * SOURCE ADAPTER CONTRACT (docs/MIGRATION.md, "Source adapters").
 *
 * A source adapter is a plain object:
 *
 *   {
 *     name: string,                                   // e.g. 'synthetic'
 *     batches({ since, batchSize }): AsyncIterable<Doc[]>,
 *     close(): Promise<void>,
 *   }
 *
 * `batches` yields arrays of at most `batchSize` legacy documents, ordered by
 * (changedAt, _id) ascending, containing exactly the documents whose changedAt is
 * >= `since` (all documents when `since` is null) plus any document without a valid
 * timestamp, so that it is reported instead of silently skipped. It must be read-only.
 *
 * A Doc has the shape of one legacy `contacts` document (design §1.5):
 *   { _id: '<24 lowercase hex>', name, mobile, email, interest, subject, message,
 *     createdAt: Date, updatedAt: Date, __v }
 * Values are passed through as stored: no trimming, defaults or conversions other than
 * ObjectId → hex string.
 *
 * Phase 5A ships only the synthetic adapter below. The MongoDB adapter is Phase 5B.
 */

/** The timestamp a --since window is applied to: updatedAt, else createdAt; null if neither is valid. */
function changedAt(doc) {
  for (const value of [doc.updatedAt, doc.createdAt]) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  }
  return null;
}

function inWindow(doc, since) {
  if (!since) return true;
  const t = changedAt(doc);
  return t === null || t.getTime() >= since.getTime();
}

function compareDocs(a, b) {
  const ta = changedAt(a);
  const tb = changedAt(b);
  // Undated documents sort first (MIN_SAFE_INTEGER, not -Infinity: -Infinity - -Infinity is NaN).
  const diff = (ta ? ta.getTime() : Number.MIN_SAFE_INTEGER) - (tb ? tb.getTime() : Number.MIN_SAFE_INTEGER);
  if (diff !== 0) return diff;
  const ia = String(a._id);
  const ib = String(b._id);
  return (ia > ib) - (ia < ib);
}

function assertSource(source) {
  if (!source || typeof source.batches !== 'function' || typeof source.close !== 'function') {
    throw new MigrationError('INVALID_SOURCE', 'Source adapter must provide batches() and close()');
  }
}

/**
 * In-memory adapter over synthetic records (tests and rehearsals only). Never load real
 * customer data into it: the CLI accepts only generated records.
 */
function createSyntheticSource(records) {
  const docs = [...records];
  return {
    name: 'synthetic',
    reads: 0,
    async *batches({ since = null, batchSize }) {
      this.reads += 1;
      const selected = docs.filter((d) => inWindow(d, since)).sort(compareDocs);
      for (let i = 0; i < selected.length; i += batchSize) {
        // Copies, so callers can never mutate the "source".
        yield selected.slice(i, i + batchSize).map((d) => ({ ...d }));
      }
    },
    async close() {},
  };
}

/** Deterministic PRNG (mulberry32), so synthetic data sets are reproducible from a seed. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INTERESTS = ['', 'Insurance', 'Mutual Funds', 'Loans', 'Real Estate', 'Web and Digital', 'Group of Companies', undefined];

/**
 * Generates obviously synthetic, valid legacy documents: "Synthetic Person N", reserved
 * example.test e-mail addresses and random 10-digit numbers. No real person or data.
 */
function generateSyntheticRecords({ count, seed = 1, start = new Date('2024-01-01T00:00:00.000Z') }) {
  const rand = prng(seed);
  const records = [];
  for (let i = 0; i < count; i += 1) {
    const createdAt = new Date(start.getTime() + i * 60_000 + Math.floor(rand() * 59_000));
    const seconds = Math.floor(createdAt.getTime() / 1000).toString(16).padStart(8, '0');
    const tail = (seed.toString(16).padStart(4, '0').slice(-4) + i.toString(16).padStart(12, '0')).slice(-16);
    const interest = INTERESTS[Math.floor(rand() * INTERESTS.length)];
    const doc = {
      _id: `${seconds}${tail}`,
      name: `Synthetic Person ${i + 1}`,
      mobile: String(6_000_000_000 + Math.floor(rand() * 3_999_999_999)),
      email: rand() < 0.7 ? `synthetic.${i + 1}@example.test` : '',
      subject: interest === undefined ? 'Synthetic subject' : undefined,
      message: rand() < 0.8 ? `Synthetic message ${i + 1}. `.repeat(1 + Math.floor(rand() * 5)).trim() : '',
      createdAt,
      updatedAt: createdAt,
      __v: 0,
    };
    if (interest !== undefined) doc.interest = interest;
    records.push(doc);
  }
  return records;
}

module.exports = { changedAt, inWindow, assertSource, createSyntheticSource, generateSyntheticRecords };
