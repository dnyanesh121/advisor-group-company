'use strict';

/**
 * Fixed values for the legacy MongoDB → MySQL data load (design §10.4).
 */
module.exports = Object.freeze({
  /** Records per source batch and per MySQL transaction (§10.4). */
  BATCH_SIZE: 500,
  /**
   * The next --since watermark is the run's start time minus this overlap. Re-reading a
   * few minutes twice is harmless (the upsert is idempotent) and covers source writes that
   * were in flight when the run started.
   */
  WATERMARK_OVERLAP_MS: 5 * 60 * 1000,
  /** Named MySQL lock: only one writing migration run at a time. */
  RUN_LOCK: 'legacy-mongo-migration',
  REPORT_VERSION: 1,
});
