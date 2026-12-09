'use strict';

/**
 * Approved fixed values. These are deliberately constants, NOT environment
 * variables (AS15, D5, D6, AS8, P7). Changing any value is a design decision.
 */
const SECURITY = Object.freeze({
  session: Object.freeze({
    idleTimeoutMs: 30 * 60 * 1000, // D6 / AS15
    absoluteTimeoutMs: 8 * 60 * 60 * 1000, // D6 / AS15
    idleRefreshThrottleMs: 60 * 1000, // AS15
    cleanupSweeperIntervalMs: 60 * 1000, // AS15, independent job
  }),
  sms: Object.freeze({
    // Master switch for ALL outgoing SMS (submission acknowledgement, outbox sweeper, manual
    // retry). false: no SMS is ever sent, even if FAST2SMS_API_KEY is set; enquiries are still
    // saved and each outbox row is recorded as skipped/sms_disabled. Set to true to re-enable.
    sendingEnabled: false,
    maxAttemptsPerMobilePer24h: 3, // D5 / AS15
    outboxSweeperIntervalMs: 60 * 1000, // P7, independent job
    stuckSendingTimeoutMs: 5 * 60 * 1000, // AS7
  }),
  rateLimits: Object.freeze({
    publicEnquiry: Object.freeze({ windowMs: 10 * 60 * 1000, max: 5 }), // AS8, per IP
    adminLogin: Object.freeze({ windowMs: 15 * 60 * 1000, max: 10 }), // AS8, per IP
    adminApi: Object.freeze({ windowMs: 15 * 60 * 1000, max: 300 }), // AS8, per session
    csvExport: Object.freeze({ windowMs: 60 * 60 * 1000, max: 10 }), // AS8, per user
  }),
  lockout: Object.freeze({ failedAttempts: 5, durationMs: 15 * 60 * 1000 }), // AS8
  password: Object.freeze({ minLength: 12, maxLength: 128 }), // AS9
  bodyLimits: Object.freeze({ public: '16kb', admin: '50kb' }),
});

module.exports = { SECURITY };
