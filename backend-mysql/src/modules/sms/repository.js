'use strict';

/**
 * Outbox queries (§4.10). Rows are never deleted. All status changes are guarded by the
 * expected current status, so a late writer can never overwrite a newer state.
 */

/** Attempts counting toward the 3-per-24-hour cap for one mobile (D5, AS15). */
async function countRecentAttempts(db, mobile) {
  const [[{ n }]] = await db.query(
    `SELECT COUNT(*) AS n FROM sms_notifications s JOIN enquiries e ON e.id = s.enquiry_id
     WHERE e.mobile = ? AND s.attempted_at >= NOW(3) - INTERVAL 24 HOUR AND s.status IN ('sending', 'sent', 'failed')`,
    [mobile],
  );
  return Number(n);
}

/** Atomic claim: only the caller that moves the row from pending to sending may send it. */
async function claim(db, id) {
  const [r] = await db.query(
    "UPDATE sms_notifications SET status = 'sending', claimed_at = NOW(3) WHERE id = ? AND status = 'pending'",
    [id],
  );
  return r.affectedRows === 1;
}

async function releaseClaim(db, id) {
  await db.query("UPDATE sms_notifications SET status = 'pending', claimed_at = NULL WHERE id = ? AND status = 'sending'", [id]);
}

async function markAttempted(db, id) {
  await db.query('UPDATE sms_notifications SET attempted_at = NOW(3) WHERE id = ?', [id]);
}

async function finish(db, id, { status, reason = null, providerRequestId = null, errorMessage = null }) {
  await db.query(
    `UPDATE sms_notifications SET status = ?, status_reason = ?, provider_request_id = ?, error_message = ?, completed_at = NOW(3)
     WHERE id = ? AND status = 'sending'`,
    [status, reason, providerRequestId, errorMessage, id],
  );
}

async function findForSend(db, id) {
  const [[row]] = await db.query(
    `SELECT s.id, e.mobile, e.full_name FROM sms_notifications s JOIN enquiries e ON e.id = s.enquiry_id WHERE s.id = ?`,
    [id],
  );
  return row;
}

/** AS7: a row in `sending` for more than the threshold may have been delivered. Never re-sent automatically. */
async function failStuck(db, olderThanSeconds) {
  const [r] = await db.query(
    `UPDATE sms_notifications SET status = 'failed', status_reason = 'unknown_outcome', completed_at = NOW(3)
     WHERE status = 'sending' AND claimed_at < NOW(3) - INTERVAL ? SECOND`,
    [olderThanSeconds],
  );
  return r.affectedRows;
}

async function pendingIds(db, limit) {
  const [rows] = await db.query("SELECT id FROM sms_notifications WHERE status = 'pending' ORDER BY id LIMIT ?", [limit]);
  return rows.map((r) => r.id);
}

/** Outbox row written in the enquiry transaction (§4.4): pending, or skipped/<skipReason> (BL6). */
async function insertOutboxRow(db, { enquiryId, trigger, requestedByAdminId = null, enabled, skipReason = 'no_api_key' }) {
  const [r] = await db.query(
    `INSERT INTO sms_notifications (enquiry_id, trigger_type, requested_by_admin_id, status, status_reason, completed_at)
     VALUES (?, ?, ?, ?, ?, ${enabled ? 'NULL' : 'NOW(3)'})`,
    [enquiryId, trigger, requestedByAdminId, enabled ? 'pending' : 'skipped', enabled ? null : skipReason],
  );
  return r.insertId;
}

module.exports = {
  countRecentAttempts,
  claim,
  releaseClaim,
  markAttempted,
  finish,
  findForSend,
  failStuck,
  pendingIds,
  insertOutboxRow,
};
