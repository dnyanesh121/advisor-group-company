'use strict';

const path = require('node:path');
const {
  SESSION_SQL_MODE,
  SESSION_INIT_SQL,
  resolveCa,
  connectionOptions,
  createPool,
  buildKnexConfig,
} = require('../../src/config/database');

const env = { DB_HOST: 'h', DB_PORT: 3306, DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd', DB_SSL: false, DB_POOL_MAX: 10 };
const PEM = '-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----\n';

describe('database configuration', () => {
  test('strict SQL mode prevents silent truncation (AS13)', () => {
    expect(SESSION_SQL_MODE).toContain('STRICT_TRANS_TABLES');
    expect(SESSION_INIT_SQL).toContain("time_zone = '+00:00'");
  });

  test('connection options use utf8mb4, UTC and string BIGINTs', () => {
    const o = connectionOptions(env);
    expect(o).toMatchObject({ charset: 'utf8mb4', timezone: 'Z', supportBigNumbers: true, bigNumberStrings: true });
    expect(o.ssl).toBeUndefined();
  });

  test('public key retrieval only when explicitly enabled', () => {
    expect(connectionOptions(env).allowPublicKeyRetrieval).toBeUndefined();
    expect(connectionOptions({ ...env, DB_ALLOW_PUBLIC_KEY_RETRIEVAL: true }).allowPublicKeyRetrieval).toBe(true);
  });

  test('TLS verifies the server certificate when enabled', () => {
    const o = connectionOptions({ ...env, DB_SSL: true });
    expect(o.ssl).toEqual({ rejectUnauthorized: true, minVersion: 'TLSv1.2' });
  });

  test('CA may be inline PEM or a file path', () => {
    expect(resolveCa(undefined)).toBeUndefined();
    expect(resolveCa(PEM)).toBe(PEM);
    const readFile = jest.fn().mockReturnValue(PEM);
    expect(resolveCa('/etc/ca.pem', readFile)).toBe(PEM);
    expect(readFile).toHaveBeenCalledWith('/etc/ca.pem', 'utf8');
    const o = connectionOptions({ ...env, DB_SSL: true, DB_SSL_CA: '/etc/ca.pem' }, { readFile });
    expect(o.ssl.ca).toBe(PEM);
  });

  test('mysql2/promise pool applies the session settings on every new connection', () => {
    const handlers = {};
    const fakePool = { on: (evt, fn) => (handlers[evt] = fn) };
    const mysql = { createPool: jest.fn().mockReturnValue(fakePool) };
    const pool = createPool(env, { mysql });
    expect(pool).toBe(fakePool);
    expect(mysql.createPool.mock.calls[0][0]).toMatchObject({ connectionLimit: 10, database: 'd' });
    const conn = { query: jest.fn() };
    handlers.connection(conn);
    expect(conn.query).toHaveBeenCalledWith(SESSION_INIT_SQL);
  });

  test('knex config uses mysql2, the migrations folder and session settings', (done) => {
    const cfg = buildKnexConfig(env);
    expect(cfg.client).toBe('mysql2');
    expect(cfg.migrations.directory).toBe(path.resolve(__dirname, '../../src/db/migrations'));
    expect(cfg.pool.max).toBe(5);
    const conn = { query: jest.fn((sql, cb) => cb(null)) };
    cfg.pool.afterCreate(conn, (err, c) => {
      expect(err).toBeNull();
      expect(c).toBe(conn);
      expect(conn.query.mock.calls[0][0]).toBe(SESSION_INIT_SQL);
      done();
    });
  });
});
