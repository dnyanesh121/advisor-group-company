'use strict';

const { BUSINESS_TIME_ZONE, IST_OFFSET, isDateOnly, startOfIstDay, dateRangePredicates, isOrderedRange } = require('../../src/lib/dateRange');

const iso = (d) => d.toISOString();

describe('date-range filters (IST date-only days, exact timestamps)', () => {
  test('business time zone is Asia/Kolkata, UTC+05:30', () => {
    expect(BUSINESS_TIME_ZONE).toBe('Asia/Kolkata');
    expect(IST_OFFSET).toBe('+05:30');
    // The fixed offset agrees with the IANA zone (no daylight saving in India).
    const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TIME_ZONE, timeZoneName: 'longOffset' });
    for (const month of [0, 6]) {
      expect(fmt.formatToParts(new Date(Date.UTC(2027, month, 1))).find((p) => p.type === 'timeZoneName').value).toBe('GMT+05:30');
    }
  });

  test('isDateOnly recognises YYYY-MM-DD only', () => {
    expect(isDateOnly('2027-03-14')).toBe(true);
    for (const v of ['2027-03-14T00:00:00Z', '2027-03-14T00:00:00+05:30', '', undefined, null, 20270314]) expect(isDateOnly(v)).toBe(false);
  });

  test('startOfIstDay is 18:30 UTC on the previous day', () => {
    expect(iso(startOfIstDay('2027-03-14'))).toBe('2027-03-13T18:30:00.000Z');
    expect(iso(startOfIstDay('2028-03-01'))).toBe('2028-02-29T18:30:00.000Z'); // leap year
  });

  test('no filters → no predicates', () => {
    expect(dateRangePredicates('c')).toEqual({ conditions: [], params: [] });
    expect(dateRangePredicates('c', {})).toEqual({ conditions: [], params: [] });
  });

  test('date-only: from >= 00:00 IST; to < 00:00 IST on the next day (exclusive)', () => {
    const r = dateRangePredicates('e.created_at', { from: '2027-03-14', to: '2027-03-14' });
    expect(r.conditions).toEqual(['e.created_at >= ?', 'e.created_at < ?']);
    expect(r.params.map(iso)).toEqual(['2027-03-13T18:30:00.000Z', '2027-03-14T18:30:00.000Z']);
  });

  test('date-only `to` crosses month, year and leap-day boundaries', () => {
    const next = (to) => iso(dateRangePredicates('c', { to }).params[0]);
    expect(next('2027-03-31')).toBe('2027-03-31T18:30:00.000Z'); // = 00:00 IST on 1 April
    expect(next('2027-12-31')).toBe('2027-12-31T18:30:00.000Z'); // = 00:00 IST on 1 January 2028
    expect(next('2028-02-28')).toBe('2028-02-28T18:30:00.000Z'); // = 00:00 IST on 29 February
    expect(next('2028-02-29')).toBe('2028-02-29T18:30:00.000Z'); // = 00:00 IST on 1 March
  });

  test('timestamps keep their exact, inclusive meaning (>= and <=)', () => {
    const r = dateRangePredicates('a', { from: '2027-03-14T00:00:00+05:30', to: '2027-03-14T18:29:59.999Z' });
    expect(r.conditions).toEqual(['a >= ?', 'a <= ?']);
    expect(r.params.map(iso)).toEqual(['2027-03-13T18:30:00.000Z', '2027-03-14T18:29:59.999Z']);
  });

  test('either bound alone, and mixed forms', () => {
    expect(dateRangePredicates('c', { from: '2027-03-14' }).conditions).toEqual(['c >= ?']);
    expect(dateRangePredicates('c', { to: '2027-03-14' }).conditions).toEqual(['c < ?']);
    const mixed = dateRangePredicates('c', { from: '2027-03-14', to: '2027-03-14T12:00:00Z' });
    expect(mixed.conditions).toEqual(['c >= ?', 'c <= ?']);
    expect(mixed.params.map(iso)).toEqual(['2027-03-13T18:30:00.000Z', '2027-03-14T12:00:00.000Z']);
  });
});

describe('isOrderedRange (finding B10: a reversed range is refused, not an empty result)', () => {
  test('missing bounds are always fine', () => {
    expect(isOrderedRange({})).toBe(true);
    expect(isOrderedRange()).toBe(true);
    expect(isOrderedRange({ from: '2027-03-15' })).toBe(true);
    expect(isOrderedRange({ to: '2027-03-14' })).toBe(true);
  });

  test('date-only bounds: equal days are a valid one-day range; from after to is not', () => {
    expect(isOrderedRange({ from: '2027-03-14', to: '2027-03-14' })).toBe(true);
    expect(isOrderedRange({ from: '2027-03-13', to: '2027-03-14' })).toBe(true);
    expect(isOrderedRange({ from: '2027-03-15', to: '2027-03-14' })).toBe(false);
    expect(isOrderedRange({ from: '2028-01-01', to: '2027-12-31' })).toBe(false);
  });

  test('timestamps: inclusive, so the same instant is valid and one millisecond earlier is not', () => {
    expect(isOrderedRange({ from: '2027-03-14T12:00:00Z', to: '2027-03-14T12:00:00Z' })).toBe(true);
    expect(isOrderedRange({ from: '2027-03-14T12:00:00.001Z', to: '2027-03-14T12:00:00Z' })).toBe(false);
    // Offsets are compared as instants: 17:30+05:30 is 12:00Z.
    expect(isOrderedRange({ from: '2027-03-14T17:30:00+05:30', to: '2027-03-14T12:00:00Z' })).toBe(true);
    expect(isOrderedRange({ from: '2027-03-14T17:30:00.001+05:30', to: '2027-03-14T12:00:00Z' })).toBe(false);
  });

  test('mixed: a date-only `to` covers its whole IST day', () => {
    expect(isOrderedRange({ from: '2027-03-14T23:59:59.999+05:30', to: '2027-03-14' })).toBe(true);
    expect(isOrderedRange({ from: '2027-03-15T00:00:00+05:30', to: '2027-03-14' })).toBe(false);
    // A date-only `from` starts at 00:00 IST (18:30Z the day before).
    expect(isOrderedRange({ from: '2027-03-14', to: '2027-03-13T18:30:00Z' })).toBe(true);
    expect(isOrderedRange({ from: '2027-03-14', to: '2027-03-13T18:29:59.999Z' })).toBe(false);
  });
});
