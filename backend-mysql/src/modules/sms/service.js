'use strict';

const { SECURITY } = require('../../config/security');
const { flag } = require('../../lib/db');
const { buildAckMessage } = require('./template');
const { createFast2SmsClient } = require('./fast2sms');
const repo = require('./repository');

const LOCK_WAIT_SECONDS = 10;
const SWEEP_BATCH = 50;

/**
 * Durable SMS outbox (§4.10, D5, AS7, P7).
 * - `client` is null when FAST2SMS_API_KEY is not configured: nothing is ever sent.
 * - dispatch(): claim → per-mobile lock → 24 h cap check → mark attempted → provider call → outcome.
 * - No automatic retry of failed rows (AS7). Failures never touch the enquiry or its response.
 * - Logs carry ids and reason codes only: never the mobile, name, message or API key.
 */
function createSmsService({ pool, logger, client, lockWaitSeconds = LOCK_WAIT_SECONDS, skipReason = 'no_api_key' }) {
  const inflight = new Set();
  const cap = SECURITY.sms.maxAttemptsPerMobilePer24h;

  /** Holds the per-mobile lock only for the cap check, never during the provider call. */
  async function reserveAttempt(id, mobile) {
    const conn = await pool.getConnection();
    try {
      const lockName = `sms:${mobile}`;
      const [[{ got }]] = await conn.query('SELECT GET_LOCK(?, ?) AS got', [lockName, lockWaitSeconds]);
      if (!flag(got)) {
        await repo.releaseClaim(conn, id); // nothing was attempted; the sweeper picks it up again
        return 'lock_timeout';
      }
      try {
        if ((await repo.countRecentAttempts(conn, mobile)) >= cap) {
          await repo.finish(conn, id, { status: 'skipped', reason: 'daily_cap' });
          return 'daily_cap';
        }
        await repo.markAttempted(conn, id);
        return 'reserved';
      } finally {
        await conn.query('SELECT RELEASE_LOCK(?)', [lockName]);
      }
    } finally {
      conn.release();
    }
  }

  async function dispatch(id) {
    if (!(await repo.claim(pool, id))) return 'not_claimed';
    if (!client) {
      await repo.finish(pool, id, { status: 'skipped', reason: skipReason });
      return 'skipped';
    }
    const row = await repo.findForSend(pool, id);
    const reservation = await reserveAttempt(id, row.mobile);
    if (reservation !== 'reserved') return reservation;
    try {
      const { requestId } = await client.send(row.mobile, buildAckMessage(row.full_name));
      await repo.finish(pool, id, { status: 'sent', providerRequestId: requestId });
      return 'sent';
    } catch (err) {
      const reason = err && err.reason === 'timeout' ? 'timeout' : 'provider_error';
      await repo.finish(pool, id, { status: 'failed', reason, errorMessage: err && err.reason ? err.message : 'Unexpected send error' });
      logger.warn({ smsId: String(id), reason }, 'sms send failed');
      return 'failed';
    }
  }

  /** Fire-and-forget after commit. Errors are logged, never thrown into a request. */
  function dispatchSoon(id) {
    const p = dispatch(id)
      .catch((err) => logger.warn({ smsId: String(id), code: err && err.code }, 'sms dispatch error'))
      .finally(() => inflight.delete(p));
    inflight.add(p);
    return p;
  }

  /** Outbox sweeper body: fail stuck rows (AS7), then send pending rows oldest first. */
  async function sweep() {
    const stuck = await repo.failStuck(pool, SECURITY.sms.stuckSendingTimeoutMs / 1000);
    if (stuck > 0) logger.warn({ stuck }, 'sms sweeper: sending rows marked failed/unknown_outcome');
    const ids = await repo.pendingIds(pool, SWEEP_BATCH);
    for (const id of ids) {
      try {
        await dispatch(id);
      } catch (err) {
        logger.warn({ smsId: String(id), code: err && err.code }, 'sms sweeper: dispatch error');
      }
    }
    return { stuck, processed: ids.length };
  }

  /** Waits for in-flight post-commit dispatches (graceful shutdown and tests). */
  async function drain() {
    while (inflight.size) await Promise.allSettled([...inflight]);
  }

  return { enabled: Boolean(client), skipReason: client ? null : skipReason, dispatch, dispatchSoon, sweep, drain };
}

/**
 * Builds the service from configuration. SMS switched off (SECURITY.sms.sendingEnabled) or no
 * key → no client → nothing can be sent and every SMS is recorded as skipped.
 */
function createSmsFromEnv(env, { pool, logger, transport, sendingEnabled = SECURITY.sms.sendingEnabled }) {
  if (!sendingEnabled) return createSmsService({ pool, logger, client: null, skipReason: 'sms_disabled' });
  const client = env.FAST2SMS_API_KEY ? createFast2SmsClient({ apiKey: env.FAST2SMS_API_KEY, transport }) : null;
  return createSmsService({ pool, logger, client });
}

module.exports = { createSmsService, createSmsFromEnv };
