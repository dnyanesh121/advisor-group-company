'use strict';

// Enquiry handling with a mocked database: company scope (§4.6.2), status, classification and
// assignment (AS5, AS11, C8, §4.6.4), soft delete (D3), notes, manual SMS retry (§4.10, AS7),
// assignee eligibility (AS14), list filters (§4.12) and the public submission (§4.4, B4).
const service = require('../../src/modules/enquiries/service');
const repo = require('../../src/modules/enquiries/repository');
const { isEligibleAssignee, listEligibleAssignees } = require('../../src/modules/admin-users/eligibility');
const { submitEnquiry, DUPLICATE_WINDOW_MINUTES } = require('../../src/modules/enquiries/submission');
const { fakeDb, rows, ok, audits } = require('./support/fakeDb');

const CTX = { adminId: 3, ip: '::1', requestId: 'req-1' };
const SCOPE = { all: false, businessIds: [4], businesses: [{ id: 4, slug: 'loans', name: 'Loans' }] };
const ALL = { all: true, businessIds: [4, 5], businesses: [] };
const ENQ = {
  id: 11,
  public_id: 'e-1',
  business_id: 4,
  business_slug: 'loans',
  business_name: 'Loans',
  full_name: 'Ravi Kumar',
  mobile: '9876543210',
  email: 'ravi@example.com',
  subject: null,
  message: 'Please call me',
  status_code: 'new',
  assigned_admin_id: null,
  assignee_public_id: null,
  assignee_name: null,
  latest_sms_status: null,
  latest_sms_reason: null,
  created_at: 'c',
  updated_at: 'u',
};

/** A user row for the locking eligibility read. */
const userRow = (over = {}) => ({ is_active: '1', role_id: 2, role_code: 'admin', ...over });

function enquiryDb(row = ENQ, extra = []) {
  return fakeDb([
    ...extra,
    [/e\.public_id = \?/, row ? rows(row) : rows()],
    ['INSERT INTO audit_logs', ok()],
    ['UPDATE enquiries SET', ok()],
  ]);
}
const expectRolledBack = (db) => expect(db.events).toEqual(['begin', 'rollback', 'release']);
const expectCommitted = (db) => expect(db.events).toEqual(['begin', 'commit', 'release']);

describe('scoped single-record access (§4.6.2)', () => {
  test('getEnquiry returns the serialised enquiry within scope', async () => {
    const db = enquiryDb();
    await expect(service.getEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1' })).resolves.toMatchObject({
      id: 'e-1',
      name: 'Ravi Kumar',
      business: { slug: 'loans', name: 'Loans' },
      status: 'new',
      assignedTo: null,
      latestSms: null,
    });
    expect(db.calls[0].sql).not.toContain('FOR UPDATE');
    expect(audits(db)).toHaveLength(0);
  });

  test('unknown or soft-deleted enquiry → 404, nothing audited', async () => {
    const db = enquiryDb(null);
    await expect(service.getEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-x' })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(audits(db)).toHaveLength(0);
  });

  test('another company\'s enquiry → the same 404, and the attempt is audited as scope.denied', async () => {
    const db = enquiryDb({ ...ENQ, business_id: 5 });
    await expect(service.getEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1' })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(audits(db)).toEqual([{ adminId: 3, action: 'scope.denied', entityType: 'enquiry', entityId: 'e-1', changes: { operation: 'read' } }]);
  });

  test('an Unassigned enquiry is outside every non-super scope but inside super_admin scope', async () => {
    const unassigned = { ...ENQ, business_id: null, business_slug: null };
    await expect(service.getEnquiry(enquiryDb(unassigned), { ctx: CTX, scope: SCOPE, publicId: 'e-1' })).rejects.toMatchObject({ status: 404 });
    await expect(service.getEnquiry(enquiryDb(unassigned), { ctx: CTX, scope: ALL, publicId: 'e-1' })).resolves.toMatchObject({ business: null });
  });

  test('an out-of-scope update is denied, audited and the transaction rolled back', async () => {
    const db = enquiryDb({ ...ENQ, business_id: 5 });
    await expect(
      service.updateEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', changes: { statusCode: 'closed' } }),
    ).rejects.toMatchObject({ status: 404 });
    expect(audits(db)[0]).toMatchObject({ action: 'scope.denied', changes: { operation: 'update' } });
    expect(db.find('UPDATE enquiries')).toHaveLength(0);
    expectRolledBack(db);
  });
});

describe('updateEnquiry: status (AS5)', () => {
  test('a new status is stored by id and audited from → to', async () => {
    const db = enquiryDb(ENQ, [['SELECT id FROM enquiry_statuses', rows({ id: 2 })]]);
    await service.updateEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', changes: { statusCode: 'in_progress' } });
    expect(db.find('SELECT id FROM enquiry_statuses')[0].params).toEqual(['in_progress']);
    const update = db.find('UPDATE enquiries SET')[0];
    expect(update.sql).toContain('SET status_id = ? WHERE id = ?');
    expect(update.params).toEqual([2, 11]);
    expect(audits(db)).toEqual([
      { adminId: 3, action: 'enquiry.status_changed', entityType: 'enquiry', entityId: 'e-1', changes: { from: 'new', to: 'in_progress' } },
    ]);
    // Locked, then re-read with a locking read for the response.
    expect(db.find(/e\.public_id = \?/).map((c) => c.sql.includes('FOR UPDATE'))).toEqual([true, true]);
    expectCommitted(db);
  });

  test('the same status again changes and audits nothing', async () => {
    const db = enquiryDb();
    const result = await service.updateEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', changes: { statusCode: 'new' } });
    expect(result.status).toBe('new');
    expect(db.find('UPDATE enquiries')).toHaveLength(0);
    expect(audits(db)).toHaveLength(0);
  });
});

describe('updateEnquiry: classification (C8) and the assignee rule (§4.6.4)', () => {
  const business = (b) => ['FROM businesses WHERE slug = ? AND is_active = TRUE FOR UPDATE', b ? rows(b) : rows()];

  test('unknown or inactive business → 400 on businessSlug, rolled back', async () => {
    const db = enquiryDb(ENQ, [business(null)]);
    const err = await service.updateEnquiry(db, { ctx: CTX, scope: ALL, publicId: 'e-1', changes: { businessSlug: 'nope' } }).catch((e) => e);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION' });
    expect(err.errors).toEqual([{ field: 'businessSlug', message: 'Unknown business' }]);
    expectRolledBack(db);
  });

  test('moving to another business is stored and audited by slug', async () => {
    const db = enquiryDb(ENQ, [business({ id: 5, slug: 'insurance' })]);
    await service.updateEnquiry(db, { ctx: CTX, scope: ALL, publicId: 'e-1', changes: { businessSlug: 'insurance' } });
    expect(db.find('UPDATE enquiries SET')[0].params).toEqual([5, 11]);
    expect(audits(db)[0]).toMatchObject({ action: 'enquiry.classified', changes: { from: 'loans', to: 'insurance' } });
  });

  test('null moves the enquiry to Unassigned without a business lookup', async () => {
    const db = enquiryDb();
    await service.updateEnquiry(db, { ctx: CTX, scope: ALL, publicId: 'e-1', changes: { businessSlug: null } });
    expect(db.find('FROM businesses WHERE slug')).toHaveLength(0);
    expect(db.find('UPDATE enquiries SET')[0].params).toEqual([null, 11]);
    expect(audits(db)[0].changes).toEqual({ from: 'loans', to: null });
  });

  test('the same business again is not a change', async () => {
    const db = enquiryDb(ENQ, [business({ id: 4, slug: 'loans' })]);
    await service.updateEnquiry(db, { ctx: CTX, scope: ALL, publicId: 'e-1', changes: { businessSlug: 'loans' } });
    expect(db.find('UPDATE enquiries')).toHaveLength(0);
  });

  test('reclassifying would remove the current assignee\'s access → 409, never silently unassigned', async () => {
    const db = enquiryDb({ ...ENQ, assigned_admin_id: 9, assignee_public_id: 'u-9' }, [
      business({ id: 5, slug: 'insurance' }),
      ['FROM admin_users u WHERE u.id = ? FOR UPDATE', rows(userRow())],
      ['FROM role_permissions rp', rows({ n: '1' })],
      ['FROM admin_business_access g', rows()],
    ]);
    await expect(
      service.updateEnquiry(db, { ctx: CTX, scope: ALL, publicId: 'e-1', changes: { businessSlug: 'insurance' } }),
    ).rejects.toMatchObject({ status: 409, code: 'ASSIGNEE_SCOPE_CONFLICT' });
    expect(db.find('FROM admin_business_access g')[0].params).toEqual([9, 5]); // checked against the NEW business
    expect(db.find('UPDATE enquiries')).toHaveLength(0);
    expectRolledBack(db);
  });

  test('reclassifying is allowed when the assignee also has the new business', async () => {
    const db = enquiryDb({ ...ENQ, assigned_admin_id: 9, assignee_public_id: 'u-9' }, [
      business({ id: 5, slug: 'insurance' }),
      ['FROM admin_users u WHERE u.id = ? FOR UPDATE', rows(userRow())],
      ['FROM role_permissions rp', rows({ n: '1' })],
      ['FROM admin_business_access g', rows({ admin_id: 9 })],
    ]);
    await service.updateEnquiry(db, { ctx: CTX, scope: ALL, publicId: 'e-1', changes: { businessSlug: 'insurance' } });
    expect(audits(db).map((a) => a.action)).toEqual(['enquiry.classified']);
  });
});

describe('updateEnquiry: assignment (AS11)', () => {
  const user = (u) => ['SELECT id, public_id FROM admin_users WHERE public_id = ?', u ? rows(u) : rows()];

  test('unknown user → 400 on assignedAdminId', async () => {
    const db = enquiryDb(ENQ, [user(null)]);
    const err = await service.updateEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', changes: { assignedAdminId: 'u-x' } }).catch((e) => e);
    expect(err.errors).toEqual([{ field: 'assignedAdminId', message: 'Unknown user' }]);
  });

  test('a user without access to the company → 409', async () => {
    const db = enquiryDb(ENQ, [
      user({ id: 9, public_id: 'u-9' }),
      ['FROM admin_users u WHERE u.id = ? FOR UPDATE', rows(userRow({ is_active: '0' }))],
    ]);
    await expect(
      service.updateEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', changes: { assignedAdminId: 'u-9' } }),
    ).rejects.toMatchObject({ status: 409, code: 'ASSIGNEE_SCOPE_CONFLICT' });
  });

  test('an eligible user is assigned and audited by public id', async () => {
    const db = enquiryDb(ENQ, [
      user({ id: 9, public_id: 'u-9' }),
      ['FROM admin_users u WHERE u.id = ? FOR UPDATE', rows(userRow())],
      ['FROM role_permissions rp', rows({ n: '1' })],
      ['FROM admin_business_access g', rows({ admin_id: 9 })],
    ]);
    await service.updateEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', changes: { assignedAdminId: 'u-9' } });
    expect(db.find('UPDATE enquiries SET')[0].params).toEqual([9, 11]);
    expect(audits(db)[0]).toMatchObject({ action: 'enquiry.assigned', changes: { from: null, to: 'u-9' } });
  });

  test('null unassigns; unassigning an unassigned enquiry is not a change', async () => {
    const assigned = { ...ENQ, assigned_admin_id: 9, assignee_public_id: 'u-9', assignee_name: 'Meera' };
    const db = enquiryDb(assigned);
    await service.updateEnquiry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', changes: { assignedAdminId: null } });
    expect(audits(db)[0].changes).toEqual({ from: 'u-9', to: null });

    const db2 = enquiryDb(ENQ);
    await service.updateEnquiry(db2, { ctx: CTX, scope: SCOPE, publicId: 'e-1', changes: { assignedAdminId: null } });
    expect(db2.find('UPDATE enquiries')).toHaveLength(0);
  });

  test('status, classification and assignment in one request: one UPDATE, three audit rows, eligibility for the new business', async () => {
    const db = enquiryDb(ENQ, [
      ['SELECT id FROM enquiry_statuses', rows({ id: 3 })],
      ['FROM businesses WHERE slug = ?', rows({ id: 5, slug: 'insurance' })],
      user({ id: 9, public_id: 'u-9' }),
      ['FROM admin_users u WHERE u.id = ? FOR UPDATE', rows(userRow())],
      ['FROM role_permissions rp', rows({ n: '1' })],
      ['FROM admin_business_access g', rows({ admin_id: 9 })],
    ]);
    await service.updateEnquiry(db, {
      ctx: CTX,
      scope: ALL,
      publicId: 'e-1',
      changes: { statusCode: 'closed', businessSlug: 'insurance', assignedAdminId: 'u-9' },
    });
    const update = db.find('UPDATE enquiries SET');
    expect(update).toHaveLength(1);
    expect(update[0].sql).toContain('status_id = ?, business_id = ?, assigned_admin_id = ?');
    expect(update[0].params).toEqual([3, 5, 9, 11]);
    expect(db.find('FROM admin_business_access g')[0].params).toEqual([9, 5]);
    expect(audits(db).map((a) => a.action)).toEqual(['enquiry.status_changed', 'enquiry.classified', 'enquiry.assigned']);
  });
});

describe('soft delete and notes', () => {
  test('soft delete sets deleted_at only and audits business and status, never personal data', async () => {
    const db = enquiryDb();
    await service.softDelete(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1' });
    const del = db.find('UPDATE enquiries SET deleted_at = NOW(3)');
    expect(del.map((c) => c.params)).toEqual([[11]]);
    expect(db.find(/DELETE FROM/)).toHaveLength(0);
    expect(audits(db)).toEqual([
      { adminId: 3, action: 'enquiry.soft_deleted', entityType: 'enquiry', entityId: 'e-1', changes: { business: 'loans', status: 'new' } },
    ]);
    expect(JSON.stringify(audits(db))).not.toMatch(/Ravi|9876543210|ravi@/);
    expectCommitted(db);
  });

  test('notes are listed oldest first with their author', async () => {
    const db = enquiryDb(ENQ, [
      ['FROM enquiry_notes n', rows({ id: 1, note: 'Called', created_at: 't1', author_id: 'u-3', author_name: 'Asha' })],
    ]);
    await expect(service.listNotes(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1' })).resolves.toEqual([
      { id: '1', note: 'Called', author: { id: 'u-3', name: 'Asha' }, createdAt: 't1' },
    ]);
    expect(db.find('FROM enquiry_notes n')[0].params).toEqual([11]);
  });

  test('notes of an out-of-scope enquiry are denied (notes.read)', async () => {
    const db = enquiryDb({ ...ENQ, business_id: 5 });
    await expect(service.listNotes(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1' })).rejects.toMatchObject({ status: 404 });
    expect(audits(db)[0].changes).toEqual({ operation: 'notes.read' });
  });

  test('adding a note stores the author and audits the note id, not its text', async () => {
    const db = enquiryDb(ENQ, [
      ['INSERT INTO enquiry_notes', ok(1, 77)],
      ['SELECT id, note, created_at FROM enquiry_notes', rows({ id: 77, note: 'Sent quote', created_at: 't' })],
    ]);
    await expect(service.addNote(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', note: 'Sent quote' })).resolves.toEqual({
      id: '77',
      note: 'Sent quote',
      createdAt: 't',
    });
    expect(db.find('INSERT INTO enquiry_notes')[0].params).toEqual([11, 3, 'Sent quote']);
    expect(audits(db)[0]).toMatchObject({ action: 'enquiry.note_added', changes: { noteId: '77' } });
  });
});

describe('manual SMS retry (§4.10, AS7)', () => {
  const retryDb = (attempts, recent = 0) =>
    enquiryDb(ENQ, [
      ['SELECT id, status, status_reason FROM sms_notifications', rows(...attempts)],
      [/FROM sms_notifications s JOIN enquiries e/, rows({ n: String(recent) })],
      ['INSERT INTO sms_notifications', ok(1, 55)],
    ]);
  const retry = (db, over = {}) =>
    service.requestSmsRetry(db, { ctx: CTX, scope: SCOPE, publicId: 'e-1', smsEnabled: true, acknowledgeDuplicateRisk: undefined, ...over });

  test('SMS switched off → 409 SMS_DISABLED', async () => {
    await expect(retry(retryDb([{ status: 'failed', status_reason: 'provider_error' }]), { smsEnabled: false })).rejects.toMatchObject({
      status: 409,
      code: 'SMS_DISABLED',
    });
  });

  test.each([
    ['a queued attempt', [{ status: 'pending' }], 'SMS_RETRY_IN_PROGRESS'],
    ['an attempt being sent', [{ status: 'failed', status_reason: 'timeout' }, { status: 'sending' }], 'SMS_RETRY_IN_PROGRESS'],
    ['an earlier attempt was sent', [{ status: 'failed', status_reason: 'timeout' }, { status: 'sent' }], 'SMS_ALREADY_SENT'],
    ['no attempt at all', [], 'SMS_RETRY_NOT_ALLOWED'],
    ['the latest was skipped because SMS is disabled', [{ status: 'skipped', status_reason: 'sms_disabled' }], 'SMS_RETRY_NOT_ALLOWED'],
    ['the latest outcome is unknown and the risk is not acknowledged', [{ status: 'failed', status_reason: 'unknown_outcome' }], 'SMS_OUTCOME_UNKNOWN'],
  ])('%s → 409 %s, nothing queued', async (_l, attempts, code) => {
    const db = retryDb(attempts);
    await expect(retry(db)).rejects.toMatchObject({ status: 409, code });
    expect(db.find('INSERT INTO sms_notifications')).toHaveLength(0);
    expectRolledBack(db);
  });

  test('3 attempts for this mobile in 24 h → 409 SMS_DAILY_LIMIT', async () => {
    const db = retryDb([{ status: 'failed', status_reason: 'provider_error' }], 3);
    await expect(retry(db)).rejects.toMatchObject({ code: 'SMS_DAILY_LIMIT' });
    expect(db.find(/FROM sms_notifications s JOIN/)[0].params).toEqual(['9876543210']);
  });

  test('a failed attempt is retried: new manual_retry outbox row and audit', async () => {
    const db = retryDb([{ status: 'failed', status_reason: 'provider_error' }], 2);
    await expect(retry(db)).resolves.toEqual({ smsId: 55 });
    const insert = db.find('INSERT INTO sms_notifications')[0];
    expect(insert.params).toEqual([11, 'manual_retry', 3, 'pending', null]);
    expect(audits(db)[0]).toMatchObject({
      action: 'sms.retry_requested',
      changes: { smsId: '55', previous: { status: 'failed', reason: 'provider_error' }, acknowledgeDuplicateRisk: false },
    });
    expectCommitted(db);
  });

  test('unknown outcome with acknowledgeDuplicateRisk true, and a daily-cap skip, may be retried', async () => {
    const db = retryDb([{ status: 'failed', status_reason: 'unknown_outcome' }]);
    await retry(db, { acknowledgeDuplicateRisk: true });
    expect(audits(db)[0].changes.acknowledgeDuplicateRisk).toBe(true);
    await expect(retry(retryDb([{ status: 'skipped', status_reason: 'daily_cap' }]))).resolves.toEqual({ smsId: 55 });
  });

  test('attempts are read with a locking read so concurrent retries are serialised', async () => {
    const db = retryDb([{ status: 'failed', status_reason: 'timeout' }]);
    await retry(db);
    expect(db.find('SELECT id, status, status_reason')[0].sql).toContain('FOR UPDATE');
  });
});

describe('assignee eligibility (AS11, AS14, C8)', () => {
  const eligDb = ({ user = userRow(), perm = 1, grant = true } = {}) =>
    fakeDb([
      ['FROM admin_users u WHERE u.id = ? FOR UPDATE', user ? rows(user) : rows()],
      ['FROM role_permissions rp', rows({ n: String(perm) })],
      ['FROM admin_business_access g', grant ? rows({ admin_id: 9 }) : rows()],
    ]);

  test.each([
    ['unknown user', { user: null }, 4, false],
    ['inactive user', { user: userRow({ is_active: '0' }) }, 4, false],
    ['role without enquiries.update (viewer)', { perm: 0 }, 4, false],
    ['admin without a grant for the company', { grant: false }, 4, false],
    ['admin with a grant', {}, 4, true],
    ['super_admin, no grant needed', { user: userRow({ role_code: 'super_admin' }), grant: false }, 4, true],
    ['Unassigned: admin', {}, null, false],
    ['Unassigned: super_admin', { user: userRow({ role_code: 'super_admin' }) }, null, true],
  ])('%s → %s', async (_l, opts, businessId, expected) => {
    await expect(isEligibleAssignee(eligDb(opts), 9, businessId)).resolves.toBe(expected);
  });

  test('a super_admin is not checked against company grants', async () => {
    const db = eligDb({ user: userRow({ role_code: 'super_admin' }) });
    await isEligibleAssignee(db, 9, 4);
    expect(db.find('admin_business_access')).toHaveLength(0);
  });

  test('assignee list: Unassigned lists active super_admins only; a company passes its id', async () => {
    const db = fakeDb([[/FROM admin_users u JOIN roles r/, rows({ id: 1, public_id: 'u-1', full_name: 'Asha' })]]);
    await expect(listEligibleAssignees(db, null)).resolves.toEqual([{ id: 'u-1', name: 'Asha' }]);
    expect(db.calls[0].sql).toContain("r.code = 'super_admin'");
    expect(db.calls[0].params).toEqual([]);
    await listEligibleAssignees(db, 4);
    expect(db.calls[1].sql).toContain("p.code = 'enquiries.update'");
    expect(db.calls[1].params).toEqual([4]);
    expect(db.calls[1].sql).toMatch(/ORDER BY u\.full_name, u\.id$/);
  });
});

describe('list filter (§4.12)', () => {
  const base = { sort: 'createdAt:desc', page: 1, limit: 20 };

  test('scope: super_admin sees all; a user without grants gets an empty result without a query', async () => {
    expect(repo.scopePredicate(ALL)).toEqual({ sql: '1 = 1', params: [] });
    expect(repo.scopePredicate(SCOPE)).toEqual({ sql: 'e.business_id IN (?)', params: [[4]] });
    const db = fakeDb([]);
    await expect(repo.listEnquiries(db, { all: false, businessIds: [] }, base)).resolves.toEqual({ total: 0, items: [] });
    expect(db.calls).toHaveLength(0);
  });

  test('soft-deleted enquiries are always excluded', () => {
    expect(repo.buildFilter(ALL, {}).clause).toMatch(/^WHERE e\.deleted_at IS NULL AND 1 = 1$/);
  });

  test('"unassigned" is only for super_admin; others get nothing', () => {
    expect(repo.buildFilter(SCOPE, { business: 'unassigned' })).toBeNull();
    expect(repo.buildFilter(ALL, { business: 'unassigned' }).clause).toContain('e.business_id IS NULL');
  });

  test('filters are parameters in a fixed order; search text has its wildcards escaped', () => {
    const f = repo.buildFilter(SCOPE, { status: 'new', business: 'loans', assignedTo: 'u-9', q: '50%_off\\' });
    expect(f.clause).toContain('s.code = ? AND b.slug = ? AND au.public_id = ?');
    expect(f.params).toEqual([[4], 'new', 'loans', 'u-9', ...Array(5).fill('%50\\%\\_off\\\\%')]);
    expect(f.clause).not.toContain('50%');
  });

  test('date bounds are added as parameters', () => {
    const f = repo.buildFilter(ALL, { from: '2026-12-01', to: '2026-12-02' });
    expect(f.params.length).toBe(2);
    expect(f.clause).toContain('e.created_at');
  });

  test('list: count then a page, offset from page and limit, sort from the whitelist only', async () => {
    const db = fakeDb([
      ['SELECT COUNT(*) AS total', rows({ total: '41' })],
      [/^SELECT e\.id/, rows(ENQ)],
    ]);
    const result = await repo.listEnquiries(db, SCOPE, { ...base, sort: 'createdAt:asc', page: 3 });
    expect(result.total).toBe(41);
    expect(result.items[0]).toMatchObject({ id: 'e-1', status: 'new' });
    const page = db.calls[1];
    expect(page.sql).toContain('ORDER BY e.created_at ASC, e.id ASC LIMIT ? OFFSET ?');
    expect(page.params.slice(-2)).toEqual([20, 40]);
  });

  test('serialize: assignee and latest SMS appear only when present', () => {
    const s = repo.serialize({ ...ENQ, assignee_public_id: 'u-9', assignee_name: 'Meera', latest_sms_status: 'failed', latest_sms_reason: 'timeout' });
    expect(s.assignedTo).toEqual({ id: 'u-9', name: 'Meera' });
    expect(s.latestSms).toEqual({ status: 'failed', reason: 'timeout' });
  });

  test('export iteration: keyset pages (no OFFSET), direction follows the sort, stops on a short page', async () => {
    const pages = [[{ id: 3, created_at: 't3' }, { id: 2, created_at: 't2' }], [{ id: 1, created_at: 't1' }]];
    const db = fakeDb([[/^SELECT e\.id/, () => [pages.shift() || [], []]]]);
    const filter = repo.buildFilter(ALL, {});
    const batches = [];
    for await (const b of repo.iterateFiltered(db, filter, 'createdAt:desc', 2)) batches.push(b.map((r) => r.id));
    expect(batches).toEqual([[3, 2], [1]]);
    expect(db.calls).toHaveLength(2);
    expect(db.calls[0].sql).not.toContain('(e.created_at, e.id)');
    expect(db.calls[1].sql).toContain('(e.created_at, e.id) < (?, ?)');
    expect(db.calls[1].params).toEqual(['t2', 2, 2]);
    expect(db.calls[1].sql).not.toContain('OFFSET');
  });

  test('export iteration ascending uses ">" and an exactly full last page ends on the next empty page', async () => {
    const pages = [[{ id: 1, created_at: 't1' }, { id: 2, created_at: 't2' }], []];
    const db = fakeDb([[/^SELECT e\.id/, () => [pages.shift(), []]]]);
    const out = [];
    for await (const b of repo.iterateFiltered(db, repo.buildFilter(ALL, {}), 'createdAt:asc', 2)) out.push(b.length);
    expect(out).toEqual([2]);
    expect(db.calls[1].sql).toContain('(e.created_at, e.id) > (?, ?)');
  });

  test('countFiltered returns a number', async () => {
    const db = fakeDb([['SELECT COUNT(*) AS total', rows({ total: '7' })]]);
    await expect(repo.countFiltered(db, repo.buildFilter(ALL, {}))).resolves.toBe(7);
  });
});

describe('public submission (§4.4, AS4, B4)', () => {
  const INPUT = { name: 'Ravi Kumar', mobile: '9876543210', email: 'ravi@example.com', interest: 'Loans', subject: null, message: 'Please call me' };
  const subDb = ({ business = { id: 4, slug: 'loans', name: 'Loans' }, duplicate = null } = {}) =>
    fakeDb([
      ['FROM businesses WHERE is_active = TRUE AND name COLLATE', business ? rows(business) : rows()],
      ['SELECT public_id, created_at FROM enquiries', duplicate ? rows(duplicate) : rows()],
      ['INSERT INTO enquiries', ok(1, 101)],
      ['INSERT INTO sms_notifications', ok(1, 202)],
      ['SELECT created_at FROM enquiries WHERE id = ?', rows({ created_at: 'now' })],
    ]);

  test('a new enquiry and its pending outbox row are written in one transaction', async () => {
    const db = subDb();
    const result = await submitEnquiry(db, { input: INPUT, smsEnabled: true });
    expect(result).toEqual({ publicId: expect.stringMatching(/^[0-9a-f-]{36}$/), createdAt: 'now', smsId: 202, businessId: 4, duplicate: false });
    expect(db.find('INSERT INTO enquiries')[0].params).toEqual([result.publicId, 4, 'Ravi Kumar', '9876543210', 'ravi@example.com', null, 'Please call me']);
    expect(db.find('INSERT INTO sms_notifications')[0].params).toEqual([101, 'submission', null, 'pending', null]);
    expectCommitted(db);
  });

  test('the business is matched by its exact name; an unknown interest → 400 and nothing saved', async () => {
    const db = subDb({ business: null });
    const err = await submitEnquiry(db, { input: { ...INPUT, interest: 'loans' }, smsEnabled: true }).catch((e) => e);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION' });
    expect(err.errors).toEqual([{ field: 'interest', message: 'Unknown interest' }]);
    expect(db.find('FROM businesses')[0].params).toEqual(['loans']);
    expect(db.find('INSERT')).toHaveLength(0);
    expectRolledBack(db);
  });

  test('no interest → Unassigned, without a business lookup', async () => {
    const db = subDb();
    const result = await submitEnquiry(db, { input: { ...INPUT, interest: null }, smsEnabled: true });
    expect(result.businessId).toBeNull();
    expect(db.find('FROM businesses')).toHaveLength(0);
  });

  test('SMS disabled: the outbox row is recorded as skipped with the reason', async () => {
    const db = subDb();
    await submitEnquiry(db, { input: INPUT, smsEnabled: false, smsSkipReason: 'sms_disabled' });
    const insert = db.find('INSERT INTO sms_notifications')[0];
    expect(insert.params).toEqual([101, 'submission', null, 'skipped', 'sms_disabled']);
    expect(insert.sql).toContain('NOW(3)');
  });

  test('SMS disabled without a reason falls back to no_api_key', async () => {
    const db = subDb();
    await submitEnquiry(db, { input: INPUT, smsEnabled: false, smsSkipReason: null });
    expect(db.find('INSERT INTO sms_notifications')[0].params[4]).toBe('no_api_key');
  });

  test('an identical enquiry within the window returns the saved one: no second row, no SMS', async () => {
    const db = subDb({ duplicate: { public_id: 'e-old', created_at: 'then' } });
    await expect(submitEnquiry(db, { input: INPUT, smsEnabled: true })).resolves.toEqual({
      publicId: 'e-old',
      createdAt: 'then',
      smsId: null,
      businessId: 4,
      duplicate: true,
    });
    expect(db.find('INSERT')).toHaveLength(0);
    const check = db.find('SELECT public_id, created_at FROM enquiries')[0];
    expect(check.params).toEqual(['9876543210', 'ravi@example.com', 'Ravi Kumar', 'Please call me', null, 4]);
    expect(check.sql).toContain(`INTERVAL ${DUPLICATE_WINDOW_MINUTES} MINUTE`);
    expect(check.sql).toContain('deleted_at IS NULL');
  });
});
