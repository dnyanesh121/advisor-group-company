'use strict';

const path = require('node:path');
const {
  SESSION_SQL_MODE,
  SESSION_INIT_SQL,
  resolveCa,
  connectionOptions,
  createPool,
  buildKnexConfig,
  migrationEnv,
  buildMigrationKnexConfig,
  safeKnexMessage,
  createSafeKnexLog,
} = require('../../src/config/database');

const env = { DB_HOST: 'h', DB_PORT: 3306, DB_USER: 'u', DB_PASSWORD: 'p', DB_NAME: 'd', DB_SSL: false, DB_POOL_MAX: 10 };
const PEM = '-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----\n';

describe('database configuration', () => {
  test('strict SQL mode prevents silent truncation', () => {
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

  test('TLS verifies the server certificate and its hostname when enabled', () => {
    const o = connectionOptions({ ...env, DB_SSL: true });
    expect(o.ssl).toEqual({ rejectUnauthorized: true, verifyIdentity: true, minVersion: 'TLSv1.2' });
  });

  test('TLS hostname verification is never dropped when a CA is supplied', () => {
    const o = connectionOptions({ ...env, DB_SSL: true, DB_SSL_CA: PEM });
    expect(o.ssl).toMatchObject({ rejectUnauthorized: true, verifyIdentity: true, ca: PEM });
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

describe('runtime vs migration credentials', () => {
  const withMigration = { ...env, DB_MIGRATION_USER: 'fa_migrator', DB_MIGRATION_PASSWORD: 'migrator-only-secret' };

  test('the runtime pool always connects as DB_USER and never receives migration credentials', () => {
    const fakePool = { on: () => {} };
    const mysql = { createPool: jest.fn().mockReturnValue(fakePool) };
    createPool(withMigration, { mysql });
    const options = mysql.createPool.mock.calls[0][0];
    expect(options.user).toBe('u');
    expect(options.password).toBe('p');
    const serialized = JSON.stringify(options);
    expect(serialized).not.toContain('fa_migrator');
    expect(serialized).not.toContain('migrator-only-secret');
  });

  test('migration Knex config uses the migration account when set', () => {
    const cfg = buildMigrationKnexConfig(withMigration);
    expect(cfg.connection.user).toBe('fa_migrator');
    expect(cfg.connection.password).toBe('migrator-only-secret');
    expect(cfg.connection.database).toBe('d');
  });

  test('migration Knex config falls back to DB_USER when no migration account is set', () => {
    const cfg = buildMigrationKnexConfig(env);
    expect(cfg.connection.user).toBe('u');
    expect(cfg.connection.password).toBe('p');
    expect(migrationEnv(env)).toBe(env);
  });

  test('migrationEnv does not modify the original configuration', () => {
    const original = Object.freeze({ ...withMigration });
    const m = migrationEnv(original);
    expect(m.DB_USER).toBe('fa_migrator');
    expect(original.DB_USER).toBe('u');
  });

  test("migration Knex config prints only the label of Knex's own messages (no stack, host or user)", () => {
    const lines = [];
    const cfg = buildMigrationKnexConfig(env, { log: createSafeKnexLog((l) => lines.push(l)) });
    const stacked = 'Acquire connection error: Error: connect ECONNREFUSED 10.0.0.5:3306\n    at TCPConnectWrap.afterConnect (node:net:1638:16)';
    cfg.log.warn(stacked);
    cfg.log.error("ER_ACCESS_DENIED_ERROR: Access denied for user 'fa_migrator'@'10.0.0.9' (using password: YES)");
    cfg.log.deprecate('');
    cfg.log.debug('anything');
    expect(lines).toEqual(['knex warning: Acquire connection error', 'knex error: ER_ACCESS_DENIED_ERROR', 'knex deprecation: message']);
    expect(JSON.stringify(lines)).not.toMatch(/10\.0\.0|fa_migrator|at TCPConnectWrap/);
  });

  test('migration Knex config uses the safe logger by default, writing to stderr', () => {
    const cfg = buildMigrationKnexConfig(env);
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    cfg.log.warn('Acquire connection error: Error: boom\n    at x (/a.js:1:1)');
    expect(spy).toHaveBeenCalledWith('knex warning: Acquire connection error');
    spy.mockRestore();
    expect(safeKnexMessage(undefined)).toBe('undefined');
    expect(buildKnexConfig(env).log).toBeUndefined(); // the plain config (tests) is unchanged
  });

  test('the plain Knex config (used by tests) keeps DB_USER even when a migration account exists', () => {
    expect(buildKnexConfig(withMigration).connection.user).toBe('u');
  });
});

describe('knex configuration', () => {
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
});
