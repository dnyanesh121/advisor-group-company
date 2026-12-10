'use strict';

const { AppError } = require('../../lib/errors');
const { withTransaction } = require('../../lib/db');
const { recordAudit } = require('../audit/repository');
const { isEligibleAssignee } = require('../admin-users/eligibility');
const { SECURITY } = require('../../config/security');
const sms = require('../sms/repository');
const repo = require('./repository');

const notFound = () => new AppError(404, 'NOT_FOUND', 'Enquiry not found');

function validationError(field, message) {
  const err = new AppError(400, 'VALIDATION', 'Validation failed');
  err.errors = [{ field, message }];
  return err;
}

/**
 * Scoped single-record fetch (§4.6.2): not found / soft-deleted / outside scope → 404.
 * Out-of-scope access is audited as scope.denied on the pool (outside any transaction),
 * so the denial record survives even when the surrounding operation is aborted.
 */
async function loadScoped({ pool, db, ctx, scope, publicId, forUpdate = false, operation }) {
  const row = await repo.findByPublicId(db, publicId, { forUpdate });
  if (!row) throw notFound();
  if (!repo.inScope(scope, row)) {
    await recordAudit(pool, { ...ctx, action: 'scope.denied', entityType: 'enquiry', entityId: publicId, changes: { operation } });
    throw notFound();
  }
  return row;
}

async function getEnquiry(pool, { ctx, scope, publicId }) {
  return repo.serialize(await loadScoped({ pool, db: pool, ctx, scope, publicId, operation: 'read' }));
}

/**
 * PATCH /enquiries/:id: status (AS5), assignment (AS11) and classification (C8).
 * Permissions are checked by the route before this runs. One transaction; each
 * actual change writes its own audit row in the same transaction.
 */
async function updateEnquiry(pool, { ctx, scope, publicId, changes }) {
  return withTransaction(pool, async (conn) => {
    const row = await loadScoped({ pool, db: conn, ctx, scope, publicId, forUpdate: true, operation: 'update' });
    const sets = [];
    const params = [];
    const audits = [];

    if (changes.statusCode !== undefined && changes.statusCode !== row.status_code) {
      const [[status]] = await conn.query('SELECT id FROM enquiry_statuses WHERE code = ?', [changes.statusCode]);
      sets.push('status_id = ?');
      params.push(status.id);
      audits.push({ action: 'enquiry.status_changed', changes: { from: row.status_code, to: changes.statusCode } });
    }

    let businessId = row.business_id;
    if (changes.businessSlug !== undefined) {
      let target = null;
      if (changes.businessSlug !== null) {
        // Locking (current) read: waits for a concurrent business change and sees its result, so
        // an enquiry is never classified into a business deactivated meanwhile (TiDB plain reads
        // use the transaction's start snapshot). Single table, plain FOR UPDATE.
        const [[b]] = await conn.query('SELECT id, slug FROM businesses WHERE slug = ? AND is_active = TRUE FOR UPDATE', [changes.businessSlug]);
        if (!b) throw validationError('businessSlug', 'Unknown business');
        target = b;
      }
      const targetId = target ? target.id : null;
      if (targetId !== row.business_id) {
        businessId = targetId;
        sets.push('business_id = ?');
        params.push(targetId);
        audits.push({ action: 'enquiry.classified', changes: { from: row.business_slug, to: target ? target.slug : null } });
      }
    }

    if (changes.assignedAdminId !== undefined) {
      let assigneeId = null;
      let assigneePublicId = null;
      if (changes.assignedAdminId !== null) {
        const [[u]] = await conn.query('SELECT id, public_id FROM admin_users WHERE public_id = ?', [changes.assignedAdminId]);
        if (!u) throw validationError('assignedAdminId', 'Unknown user');
        if (!(await isEligibleAssignee(conn, u.id, businessId))) {
          throw new AppError(409, 'ASSIGNEE_SCOPE_CONFLICT', 'The selected user cannot be assigned to this enquiry');
        }
        assigneeId = u.id;
        assigneePublicId = u.public_id;
      }
      if (assigneeId !== row.assigned_admin_id) {
        sets.push('assigned_admin_id = ?');
        params.push(assigneeId);
        audits.push({ action: 'enquiry.assigned', changes: { from: row.assignee_public_id, to: assigneePublicId } });
      }
    } else if (businessId !== row.business_id && row.assigned_admin_id !== null) {
      // Conflicting reassignment (§4.6.4): never silently un-assign.
      if (!(await isEligibleAssignee(conn, row.assigned_admin_id, businessId))) {
        throw new AppError(409, 'ASSIGNEE_SCOPE_CONFLICT', 'The current assignee would lose access. Set assignedAdminId in the same request.');
      }
    }

    if (sets.length) {
      await conn.query(`UPDATE enquiries SET ${sets.join(', ')} WHERE id = ?`, [...params, row.id]);
      for (const a of audits) {
        await recordAudit(conn, { ...ctx, entityType: 'enquiry', entityId: publicId, ...a });
      }
    }
    // Re-read under the row lock this transaction already holds: a locking (current) read, so
    // the response shows committed values. A plain read would return the transaction's start
    // snapshot on TiDB, missing changes committed while this request waited for the lock.
    return repo.serialize(await repo.findByPublicId(conn, publicId, { forUpdate: true }));
  });
}

/** Soft delete (D3, AS6): sets deleted_at and audits in the same transaction. No restore API. */
async function softDelete(pool, { ctx, scope, publicId }) {
  return withTransaction(pool, async (conn) => {
    const row = await loadScoped({ pool, db: conn, ctx, scope, publicId, forUpdate: true, operation: 'delete' });
    await conn.query('UPDATE enquiries SET deleted_at = NOW(3) WHERE id = ?', [row.id]);
    await recordAudit(conn, {
      ...ctx,
      action: 'enquiry.soft_deleted',
      entityType: 'enquiry',
      entityId: publicId,
      changes: { business: row.business_slug, status: row.status_code },
    });
  });
}

async function listNotes(pool, { ctx, scope, publicId }) {
  const row = await loadScoped({ pool, db: pool, ctx, scope, publicId, operation: 'notes.read' });
  const [notes] = await pool.query(
    `SELECT n.id, n.note, n.created_at, u.public_id AS author_id, u.full_name AS author_name
     FROM enquiry_notes n JOIN admin_users u ON u.id = n.admin_id
     WHERE n.enquiry_id = ? ORDER BY n.created_at, n.id`,
    [row.id],
  );
  return notes.map((n) => ({ id: String(n.id), note: n.note, author: { id: n.author_id, name: n.author_name }, createdAt: n.created_at }));
}

async function addNote(pool, { ctx, scope, publicId, note }) {
  return withTransaction(pool, async (conn) => {
    const row = await loadScoped({ pool, db: conn, ctx, scope, publicId, forUpdate: true, operation: 'notes.write' });
    const [res] = await conn.query('INSERT INTO enquiry_notes (enquiry_id, admin_id, note) VALUES (?, ?, ?)', [row.id, ctx.adminId, note]);
    await recordAudit(conn, { ...ctx, action: 'enquiry.note_added', entityType: 'enquiry', entityId: publicId, changes: { noteId: String(res.insertId) } });
    const [[n]] = await conn.query('SELECT id, note, created_at FROM enquiry_notes WHERE id = ?', [res.insertId]);
    return { id: String(n.id), note: n.note, createdAt: n.created_at };
  });
}

const conflict = (code, message) => new AppError(409, code, message);

/**
 * Manual SMS retry (§4.10, AS7). Never automatic. Creates a NEW outbox row
 * (manual_retry, requested_by_admin_id) and audits it in the same transaction.
 * The enquiry row is locked, so concurrent retries for one enquiry are serialised.
 * Checks, in order:
 *   key missing → SMS_DISABLED
 *   (a) a pending/sending attempt exists → SMS_RETRY_IN_PROGRESS
 *   (b) any attempt was sent → SMS_ALREADY_SENT
 *   latest attempt is not failed or skipped/daily_cap (including no attempt at all) → SMS_RETRY_NOT_ALLOWED
 *   (c) latest is failed/unknown_outcome without acknowledgeDuplicateRisk → SMS_OUTCOME_UNKNOWN
 *   (d) 3 attempts for this mobile in 24 h → SMS_DAILY_LIMIT (re-checked under the per-mobile lock at send time)
 */
async function requestSmsRetry(pool, { ctx, scope, publicId, acknowledgeDuplicateRisk, smsEnabled }) {
  return withTransaction(pool, async (conn) => {
    const row = await loadScoped({ pool, db: conn, ctx, scope, publicId, forUpdate: true, operation: 'sms.retry' });
    if (!smsEnabled) throw conflict('SMS_DISABLED', 'SMS sending is not configured');
    // A locking (current) read: after waiting for the enquiry lock it sees the attempt a
    // concurrent retry just committed. A plain read would not on TiDB, whose plain reads use the
    // transaction's start snapshot, and both retries would insert an outbox row.
    const [attempts] = await conn.query(
      'SELECT id, status, status_reason FROM sms_notifications WHERE enquiry_id = ? ORDER BY id DESC FOR UPDATE',
      [row.id],
    );
    if (attempts.some((a) => a.status === 'pending' || a.status === 'sending')) {
      throw conflict('SMS_RETRY_IN_PROGRESS', 'An SMS for this enquiry is already queued or being sent');
    }
    if (attempts.some((a) => a.status === 'sent')) throw conflict('SMS_ALREADY_SENT', 'An SMS for this enquiry was already sent');
    const latest = attempts[0];
    const retryable = latest && (latest.status === 'failed' || (latest.status === 'skipped' && latest.status_reason === 'daily_cap'));
    if (!retryable) throw conflict('SMS_RETRY_NOT_ALLOWED', 'Only a failed or daily-limit-skipped SMS can be retried');
    if (latest.status_reason === 'unknown_outcome' && acknowledgeDuplicateRisk !== true) {
      throw conflict('SMS_OUTCOME_UNKNOWN', 'The previous SMS may have been delivered. Set acknowledgeDuplicateRisk to retry.');
    }
    if ((await sms.countRecentAttempts(conn, row.mobile)) >= SECURITY.sms.maxAttemptsPerMobilePer24h) {
      throw conflict('SMS_DAILY_LIMIT', 'The SMS limit for this mobile number has been reached for the last 24 hours');
    }
    const smsId = await sms.insertOutboxRow(conn, {
      enquiryId: row.id,
      trigger: 'manual_retry',
      requestedByAdminId: ctx.adminId,
      enabled: true,
    });
    await recordAudit(conn, {
      ...ctx,
      action: 'sms.retry_requested',
      entityType: 'enquiry',
      entityId: publicId,
      changes: {
        smsId: String(smsId),
        previous: { status: latest.status, reason: latest.status_reason },
        acknowledgeDuplicateRisk: acknowledgeDuplicateRisk === true,
      },
    });
    return { smsId };
  });
}

module.exports = { getEnquiry, updateEnquiry, softDelete, listNotes, addNote, requestSmsRetry };
