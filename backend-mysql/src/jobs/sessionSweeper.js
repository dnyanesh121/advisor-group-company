'use strict';

const { SECURITY } = require('../config/security');
const { endExpiredSessions } = require('../modules/auth/sessions');

/**
 * Session cleanup sweeper (AS15): every 60 s, independent of the SMS outbox sweeper (P7).
 * Marks expired sessions as ended; never deletes rows.
 */
function startSessionSweeper(pool, logger, { intervalMs = SECURITY.session.cleanupSweeperIntervalMs } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const ended = await endExpiredSessions(pool);
      if (ended > 0) logger.info({ ended }, 'session sweeper: expired sessions ended');
    } catch (err) {
      logger.warn({ code: err && err.code }, 'session sweeper failed');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}

module.exports = { startSessionSweeper };
