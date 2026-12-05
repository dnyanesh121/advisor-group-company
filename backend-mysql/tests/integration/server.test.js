'use strict';

const request = require('supertest');
const { loadEnv } = require('../../src/config/env');
const { start } = require('../../src/server');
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

  test('fails fast when the database is unreachable', async () => {
    const env = { ...loadEnv(), PORT: 0, DB_PORT: 1, DB_POOL_MAX: 1 };
    const pool = require('../../src/config/database').createPool(env);
    await expect(start(env, { logger: createLogger({ level: 'silent' }), pool })).rejects.toBeDefined();
    await pool.end();
  });
});
