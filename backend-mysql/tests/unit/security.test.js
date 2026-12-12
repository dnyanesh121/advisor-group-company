'use strict';

const { SECURITY } = require('../../src/config/security');

describe('approved fixed values', () => {
  test('sessions: idle 30 min, absolute 8 h, refresh throttle 1 min, cleanup sweeper 60 s (D6, AS15)', () => {
    expect(SECURITY.session).toEqual({
      idleTimeoutMs: 1_800_000,
      absoluteTimeoutMs: 28_800_000,
      idleRefreshThrottleMs: 60_000,
      cleanupSweeperIntervalMs: 60_000,
    });
  });

  test('SMS: switched off; 3 per mobile per 24 h, outbox sweeper 60 s, stuck sending 5 min (D5, P7, AS7)', () => {
    expect(SECURITY.sms).toEqual({
      sendingEnabled: false,
      maxAttemptsPerMobilePer24h: 3,
      outboxSweeperIntervalMs: 60_000,
      stuckSendingTimeoutMs: 300_000,
    });
  });

  test('rate limits and lockout (AS8)', () => {
    expect(SECURITY.rateLimits.publicEnquiry).toEqual({ windowMs: 600_000, max: 5 });
    expect(SECURITY.rateLimits.adminLogin).toEqual({ windowMs: 900_000, max: 10 });
    expect(SECURITY.rateLimits.adminApi).toEqual({ windowMs: 900_000, max: 300 });
    expect(SECURITY.rateLimits.csvExport).toEqual({ windowMs: 3_600_000, max: 10 });
    expect(SECURITY.lockout).toEqual({ failedAttempts: 5, accountFailedAttempts: 20, durationMs: 900_000 });
  });

  test('password policy 12-128 (AS9)', () => {
    expect(SECURITY.password).toEqual({ minLength: 12, maxLength: 128 });
  });

  test('values are immutable at runtime', () => {
    expect(Object.isFrozen(SECURITY)).toBe(true);
    expect(Object.isFrozen(SECURITY.sms)).toBe(true);
    expect(Object.isFrozen(SECURITY.rateLimits.publicEnquiry)).toBe(true);
  });
});
