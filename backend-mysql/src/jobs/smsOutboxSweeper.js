'use strict';

const { SECURITY } = require('../config/security');

/**
 * SMS outbox sweeper (P7): every 60 s, a separate job from the session cleanup sweeper
 * (AS15); the two are never combined. Sends pending rows and marks rows stuck in
 * `sending` for more than 5 minutes as failed/unknown_outcome (AS7).
 */
function startSmsOutboxSweeper(sms, logger, { intervalMs = SECURITY.sms.outboxSweeperIntervalMs } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await sms.sweep();
    } catch (err) {
      logger.warn({ code: err && err.code }, 'sms outbox sweeper failed');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}

module.exports = { startSmsOutboxSweeper };
