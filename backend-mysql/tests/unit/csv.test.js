'use strict';

const { BOM, csvCell, csvRow } = require('../../src/lib/csv');
const { EventEmitter } = require('node:events');
const { toCells, auditFilters, write, exportEnquiries } = require('../../src/modules/enquiries/export');

describe('CSV cells (§4.12)', () => {
  test('always quoted; inner quotes doubled; null and undefined are empty', () => {
    expect(csvCell('plain')).toBe('"plain"');
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
    expect(csvCell(42)).toBe('"42"');
  });

  test('formula-injection defence: = + - @ tab CR at the start are prefixed with a quote', () => {
    for (const lead of ['=', '+', '-', '@', '\t', '\r']) {
      expect(csvCell(`${lead}cmd`)).toBe(`"'${lead}cmd"`);
    }
    // Only the first character matters.
    expect(csvCell('a=b')).toBe('"a=b"');
    expect(csvCell('9876543210')).toBe('"9876543210"');
  });

  test('rows end with CRLF; BOM is U+FEFF', () => {
    expect(csvRow(['a', null])).toBe('"a",""\r\n');
    expect(BOM).toBe('﻿');
  });
});

describe('export helpers', () => {
  test('latest SMS without a reason shows the status only', () => {
    const cells = toCells({ public_id: 'x', created_at: new Date('2026-12-01T00:00:00Z'), business_name: null, status_code: 'new', latest_sms_status: 'sent', latest_sms_reason: null });
    expect(cells[2]).toBe('Unassigned');
    expect(cells[10]).toBe('sent');
  });

  test('audit filters drop pagination and the search text', () => {
    expect(auditFilters({ q: 'Asha', status: 'new', sort: 'createdAt:desc' })).toEqual({ status: 'new', sort: 'createdAt:desc', search: true });
    expect(auditFilters({ sort: 'createdAt:asc' })).toEqual({ sort: 'createdAt:asc', search: false });
  });
});

describe('export stream back-pressure', () => {
  const fakeRes = (accepts) => Object.assign(new EventEmitter(), { write: jest.fn(() => accepts) });

  test('returns immediately when the socket accepts the chunk', () => {
    expect(write(fakeRes(true), 'x')).toBeUndefined();
  });

  test('waits for drain when the buffer is full, then removes its listeners', async () => {
    const res = fakeRes(false);
    const p = write(res, 'x');
    expect(res.listenerCount('drain')).toBe(1);
    res.emit('drain');
    await p;
    expect(res.listenerCount('drain') + res.listenerCount('close')).toBe(0);
  });

  test('stops waiting if the client disconnects', async () => {
    const res = fakeRes(false);
    const p = write(res, 'x');
    res.emit('close');
    await p;
    expect(res.listenerCount('drain') + res.listenerCount('close')).toBe(0);
  });
});

describe('exportEnquiries resilience (mocked database)', () => {
  const row = { public_id: 'p1', created_at: new Date('2026-12-01T00:00:00Z'), business_name: 'Loans', status_code: 'new', full_name: 'A', mobile: '9876543210' };
  const ctx = { adminId: 1, ip: null, requestId: 'r1' };
  const logger = { error: jest.fn() };
  const makeRes = () => {
    const res = Object.assign(new EventEmitter(), { destroyed: false, headersSent: false, end: jest.fn(), destroy: jest.fn() });
    res.status = () => res;
    res.set = () => res;
    res.write = jest.fn(() => {
      res.headersSent = true;
      return true;
    });
    return res;
  };

  test('a client that disconnects stops the stream; the snapshot is still committed and released', async () => {
    const conn = { query: jest.fn(async (sql) => (/COUNT/.test(sql) ? [[{ total: '1' }]] : /ORDER BY/.test(sql) ? [[row]] : [[]])), release: jest.fn() };
    const pool = { getConnection: async () => conn, query: jest.fn().mockResolvedValue([{}]) };
    const res = makeRes();
    res.write.mockImplementation(() => {
      res.headersSent = true;
      res.destroyed = true; // client went away after the header row
      return true;
    });
    await exportEnquiries(pool, { ctx, scope: { all: true }, filters: { sort: 'createdAt:desc' }, res, logger });
    expect(res.write).toHaveBeenCalledTimes(1);
    expect(conn.query).toHaveBeenCalledWith('COMMIT');
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  test('if ROLLBACK itself fails, the original error is still reported and the connection released', async () => {
    const boom = Object.assign(new Error('x'), { code: 'ER_FAKE' });
    const conn = {
      query: jest.fn(async (sql) => {
        if (/COUNT|ROLLBACK/.test(sql)) throw boom;
        return [[]];
      }),
      release: jest.fn(),
    };
    const pool = { getConnection: async () => conn, query: jest.fn() };
    await expect(exportEnquiries(pool, { ctx, scope: { all: true }, filters: { sort: 'createdAt:desc' }, res: makeRes(), logger })).rejects.toBe(boom);
    expect(pool.query).not.toHaveBeenCalled(); // no audit row, no data
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
});
