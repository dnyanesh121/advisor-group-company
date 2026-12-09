'use strict';

/**
 * Date filters for the enquiry list and CSV export (`from`, `to`).
 *
 * The API accepts two forms, validated by `isoDate` in lib/validation.js:
 *
 * - A full ISO 8601 timestamp with `Z` or an offset (2026-12-09T18:30:00Z,
 *   2026-12-10T00:00:00+05:30): an exact instant. `from` is inclusive (>=) and `to` is
 *   inclusive (<=), as before.
 * - A date only (2026-12-09): a calendar day in India Standard Time (Asia/Kolkata,
 *   UTC+05:30, no daylight saving). `from` starts at 00:00 IST that day (>=). `to` covers
 *   the WHOLE day: it ends before 00:00 IST the next day (exclusive <), so an enquiry at
 *   23:59:59.999 IST is included and one at 00:00 IST the next day is not.
 *
 * Timestamps are stored in UTC (DATETIME(3), session time_zone '+00:00'); the boundaries
 * are returned as Date instants, which the driver sends in UTC.
 */

const BUSINESS_TIME_ZONE = 'Asia/Kolkata';
const IST_OFFSET = '+05:30'; // Asia/Kolkata has had no daylight saving since 1945.
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const isDateOnly = (value) => typeof value === 'string' && DATE_ONLY.test(value);

/** 00:00 IST on the given calendar date (YYYY-MM-DD), as an instant. */
function startOfIstDay(date) {
  return new Date(`${date}T00:00:00.000${IST_OFFSET}`);
}

/**
 * SQL predicates for `column` from the validated `from` / `to` values.
 * Returns { conditions: string[], params: Date[] }; both empty when neither is given.
 */
function dateRangePredicates(column, { from, to } = {}) {
  const conditions = [];
  const params = [];
  if (from) {
    conditions.push(`${column} >= ?`);
    params.push(isDateOnly(from) ? startOfIstDay(from) : new Date(from));
  }
  if (to) {
    if (isDateOnly(to)) {
      conditions.push(`${column} < ?`);
      params.push(new Date(startOfIstDay(to).getTime() + DAY_MS));
    } else {
      conditions.push(`${column} <= ?`);
      params.push(new Date(to));
    }
  }
  return { conditions, params };
}

module.exports = { BUSINESS_TIME_ZONE, IST_OFFSET, isDateOnly, startOfIstDay, dateRangePredicates };
