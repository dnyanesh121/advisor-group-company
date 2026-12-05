'use strict';

const { recordAudit, auditContext } = require('../../src/modules/audit/repository');
const { duplicate } = require('../../src/modules/businesses/routes');
const { AppError } = require('../../src/lib/errors');

describe('audit helpers', () => {
  test('recordAudit defaults optional fields to NULL and serialises changes', async () => {
    const db = { query: jest.fn().mockResolvedValue([{}]) };
    await recordAudit(db, { action: 'scope.denied', entityType: 'enquiry' });
    expect(db.query.mock.calls[0][1]).toEqual([null, 'scope.denied', 'enquiry', null, null, null, null]);
    await recordAudit(db, { adminId: 7, action: 'a.b', entityType: 'x', entityId: 'id', changes: { k: 1 }, ip: '::1', requestId: 'r' });
    expect(db.query.mock.calls[1][1]).toEqual([7, 'a.b', 'x', 'id', '{"k":1}', '::1', 'r']);
  });

  test('auditContext works with and without an authenticated admin', () => {
    expect(auditContext({ id: 'r1', ip: '1.2.3.4', admin: { id: 3 } })).toEqual({ adminId: 3, ip: '1.2.3.4', requestId: 'r1' });
    expect(auditContext({ id: 'r2' })).toEqual({ adminId: null, ip: null, requestId: 'r2' });
  });
});

describe('business duplicate mapping', () => {
  test('ER_DUP_ENTRY → 409; other errors pass through unchanged', () => {
    const dup = duplicate({ code: 'ER_DUP_ENTRY' });
    expect(dup).toBeInstanceOf(AppError);
    expect(dup.status).toBe(409);
    const other = new Error('x');
    expect(duplicate(other)).toBe(other);
  });
});
