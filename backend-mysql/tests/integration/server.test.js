'use strict';

const request = require('supertest');
const { loadEnv } = require('../../src/config/env');
const { start, KEEP_ALIVE_TIMEOUT_MS, HEADERS_TIMEOUT_MS } = require('../../src/server');
const { createLogger } = require('../../src/lib/logger');

describe('server start/stop against real MySQL', () => {
  test('starts, reports healthy, and shuts down cleanly', async () => {
    const env = { ...loadEnv(), PORT: 0 };
    const { server, stop } = await start(env, { logger: createLogger({ level: 'silent' }) });
    try {
      const res = await request(server).get('/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok', db: 'ok' });
    } finally {
      await stop();
    }
  });

  test('creates its own logger and pool when none are given', async () => {
    const env = { ...loadEnv(), PORT: 0, LOG_LEVEL: 'silent' };
    const { stop, sweeper } = await start(env);
    expect(typeof sweeper.tick).toBe('function');
    await stop();
  });

  test('starts the SMS outbox sweeper as a separate job and drains in-flight SMS on stop (P7)', async () => {
    const env = { ...loadEnv(), PORT: 0, LOG_LEVEL: 'silent' };
    const { stop, sweeper, smsSweeper, sms } = await start(env);
    expect(typeof smsSweeper.tick).toBe('function');
    expect(smsSweeper).not.toBe(sweeper);
    expect(sms.enabled).toBe(false); // no FAST2SMS_API_KEY in tests
    await smsSweeper.tick();
    await stop();
  });

  test('uses an injected SMS service', async () => {
    const env = { ...loadEnv(), PORT: 0 };
    const sms = { enabled: false, sweep: jest.fn().mockResolvedValue({}), drain: jest.fn().mockResolvedValue(), dispatchSoon: jest.fn() };
    const { stop, smsSweeper, sms: used } = await start(env, { logger: createLogger({ level: 'silent' }), sms });
    expect(used).toBe(sms);
    await smsSweeper.tick();
    expect(sms.sweep).toHaveBeenCalledTimes(1);
    await stop();
    expect(sms.drain).toHaveBeenCalledTimes(1);
  });

  test('development/test (HOST unset): listens on all interfaces, as before', async () => {
    const env = { ...loadEnv(), PORT: 0 };
    expect(env.HOST).toBeUndefined();
    const { server, stop } = await start(env, { logger: createLogger({ level: 'silent' }) });
    try {
      expect(['::', '0.0.0.0']).toContain(server.address().address);
    } finally {
      await stop();
    }
  });

  test('production default (HOST 127.0.0.1): listens on loopback only, and logs the address', async () => {
    const prodHost = loadEnv({ ...process.env, DB_HOST: 'localhost', NODE_ENV: 'production', DB_SSL: 'true', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'false', SESSION_COOKIE_NAME: '__Host-fa_admin_sid', CORS_PUBLIC_ORIGINS: 'https://www.example.com' }).HOST;
    expect(prodHost).toBe('127.0.0.1');
    // Same binding with the test database's (non-TLS) connection settings.
    const env = { ...loadEnv(), PORT: 0, HOST: prodHost };
    const lines = [];
    const destination = { write: (chunk) => lines.push(JSON.parse(chunk)) };
    const { server, stop } = await start(env, { logger: createLogger({ level: 'info', destination }) });
    try {
      const { address, port } = server.address();
      expect(address).toBe('127.0.0.1');
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      expect(res.status).toBe(200);
      expect(lines.find((l) => l.msg === 'server started')).toMatchObject({ host: '127.0.0.1', port, trustProxy: env.TRUST_PROXY });
      // Idle keep-alive sockets outlive an AWS ALB's default 60 s idle timeout (no sporadic 502s).
      expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS);
      expect(KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThan(60_000);
      expect(server.headersTimeout).toBe(HEADERS_TIMEOUT_MS);
      expect(HEADERS_TIMEOUT_MS).toBeGreaterThan(KEEP_ALIVE_TIMEOUT_MS);
    } finally {
      await stop();
    }
  });

  test('fails fast when the database is unreachable', async () => {
    const env = { ...loadEnv(), PORT: 0, DB_PORT: 1, DB_POOL_MAX: 1 };
    const pool = require('../../src/config/database').createPool(env);
    await expect(start(env, { logger: createLogger({ level: 'silent' }), pool })).rejects.toBeDefined();
    await pool.end();
  });
});
