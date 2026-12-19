'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadEnv, loadLocalEnvFile } = require('../../src/config/env');

const base = { DB_HOST: 'db.local', DB_USER: 'app', DB_PASSWORD: 'placeholder', DB_NAME: 'fa_app' };
const SITE = 'https://www.website.example';

describe('loadEnv', () => {
  test('applies defaults and coerces types', () => {
    const env = loadEnv(base);
    expect(env).toMatchObject({ NODE_ENV: 'development', PORT: 5000, DB_PORT: 3306, DB_SSL: false, TRUST_PROXY: 0, DB_POOL_MAX: 10 });
    expect(Object.isFrozen(env)).toBe(true);
  });

  test('parses DB_SSL and numeric values', () => {
    const env = loadEnv({ ...base, DB_SSL: 'true', PORT: '8080', TRUST_PROXY: '1' });
    expect(env.DB_SSL).toBe(true);
    expect(env.PORT).toBe(8080);
    expect(env.TRUST_PROXY).toBe(1);
  });

  test('treats empty values as unset', () => {
    expect(loadEnv({ ...base, DB_SSL_CA: '' }).DB_SSL_CA).toBeUndefined();
  });

  test('lists missing variable names without revealing any value', () => {
    expect(() => loadEnv({ DB_PASSWORD: 'zzzzzzzzzzzz' })).toThrow(
      'Invalid environment configuration: DB_HOST, DB_NAME, DB_USER',
    );
    try {
      loadEnv({ ...base, DB_PORT: 'abc' });
    } catch (err) {
      expect(err.message).not.toContain(base.DB_PASSWORD);
      expect(err.message).toContain('DB_PORT');
    }
  });

  test('rejects unsafe database names', () => {
    expect(() => loadEnv({ ...base, DB_NAME: 'x; DROP' })).toThrow('DB_NAME');
  });

  test('public key retrieval is refused in production', () => {
    expect(() =>
      loadEnv({ ...base, NODE_ENV: 'production', DB_SSL: 'true', CORS_PUBLIC_ORIGINS: SITE, DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'true' }),
    ).toThrow('DB_ALLOW_PUBLIC_KEY_RETRIEVAL');
    expect(loadEnv({ ...base, NODE_ENV: 'test', DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'true' }).DB_ALLOW_PUBLIC_KEY_RETRIEVAL).toBe(true);
  });

  test('admin cookie and origin settings', () => {
    const env = loadEnv(base);
    expect(env.SESSION_COOKIE_NAME).toBe('__Host-fa_admin_sid');
    expect(env.CORS_ADMIN_ORIGINS).toEqual([]);
    expect(loadEnv({ ...base, CORS_ADMIN_ORIGINS: 'https://a.example, https://b.example' }).CORS_ADMIN_ORIGINS).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', DB_SSL: 'true', CORS_PUBLIC_ORIGINS: SITE, SESSION_COOKIE_NAME: 'plain_sid' })).toThrow(
      'SESSION_COOKIE_NAME',
    );
  });

  test('production requires TLS', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', CORS_PUBLIC_ORIGINS: SITE })).toThrow('DB_SSL');
    expect(loadEnv({ ...base, NODE_ENV: 'production', DB_SSL: 'true', CORS_PUBLIC_ORIGINS: SITE }).DB_SSL).toBe(true);
  });

  test('production DB_HOST: TiDB, RDS and port 4000 accepted; placeholders and whitespace refused', () => {
    const prod = { ...base, NODE_ENV: 'production', DB_SSL: 'true', CORS_PUBLIC_ORIGINS: SITE };
    // Existing Render + TiDB Cloud style (TLS, port 4000) and the new AWS RDS style.
    const tidb = loadEnv({ ...prod, DB_HOST: 'gateway01.ap-southeast-1.prod.aws.tidbcloud.com', DB_PORT: '4000' });
    expect(tidb).toMatchObject({ DB_HOST: 'gateway01.ap-southeast-1.prod.aws.tidbcloud.com', DB_PORT: 4000, DB_SSL: true });
    const rds = loadEnv({ ...prod, DB_HOST: 'fa-db.abc123xyz.ap-south-1.rds.amazonaws.com' });
    expect(rds).toMatchObject({ DB_HOST: 'fa-db.abc123xyz.ap-south-1.rds.amazonaws.com', DB_PORT: 3306 });
    expect(loadEnv({ ...prod, DB_HOST: 'db-host' }).DB_HOST).toBe('db-host');
    // Unusual values that are not placeholders are NOT refused (unchanged behaviour); check:config warns.
    expect(loadEnv({ ...prod, DB_HOST: 'mysql://db.example.com:4000/fa_db' }).DB_HOST).toBe('mysql://db.example.com:4000/fa_db');
    for (const bad of ['<rds-endpoint-hostname>', 'https://<site-domain>', 'db host', ' db.example.com', 'db.example.com\t', 'db>x']) {
      expect(() => loadEnv({ ...prod, DB_HOST: bad })).toThrow('Invalid environment configuration: DB_HOST');
    }
    // The error names the variable, never the value.
    let message = '';
    try { loadEnv({ ...prod, DB_HOST: '<secret-looking-value>' }); } catch (err) { message = err.message; }
    expect(message).not.toContain('secret-looking-value');
    // Outside production the value is not checked (local and CI databases).
    expect(loadEnv({ ...base, DB_HOST: '<anything>' }).DB_HOST).toBe('<anything>');
  });

  test('B11: with TLS, an IP-address DB_HOST is refused in every environment (the certificate name could not be verified)', () => {
    const tls = { ...base, DB_SSL: 'true' };
    const prod = { ...tls, NODE_ENV: 'production', CORS_PUBLIC_ORIGINS: SITE };
    for (const ip of ['10.0.1.5', '172.17.0.2', '127.0.0.1', '::1', 'fd00::5']) {
      for (const env of [prod, tls, { ...tls, NODE_ENV: 'test' }]) {
        let message = '';
        try { loadEnv({ ...env, DB_HOST: ip }); } catch (err) { message = err.message; }
        expect(message).toBe('Invalid environment configuration: DB_HOST');
        expect(message).not.toContain(ip);
      }
    }
    // DNS names (including names that only contain digits and dots partly) stay accepted with TLS.
    for (const name of ['localhost', 'db.local', '10-0-1-5.db.internal', 'gateway01.ap-southeast-1.prod.aws.tidbcloud.com']) {
      expect(loadEnv({ ...prod, DB_HOST: name }).DB_HOST).toBe(name);
    }
    // Without TLS (local and CI test databases) an IP address is unchanged.
    for (const ip of ['127.0.0.1', '::1', '10.0.1.5']) expect(loadEnv({ ...base, DB_HOST: ip }).DB_HOST).toBe(ip);
  });

  test('public CORS origins: exact origins only; required (https) in production', () => {
    expect(loadEnv(base).CORS_PUBLIC_ORIGINS).toEqual([]);
    expect(loadEnv({ ...base, CORS_PUBLIC_ORIGINS: 'https://a.example, http://localhost:5173' }).CORS_PUBLIC_ORIGINS).toEqual([
      'https://a.example',
      'http://localhost:5173',
    ]);
    for (const bad of ['https://a.example/', 'https://a.example/path', 'a.example', 'ftp://a.example', '*', 'https://*.example']) {
      expect(() => loadEnv({ ...base, CORS_PUBLIC_ORIGINS: bad })).toThrow('CORS_PUBLIC_ORIGINS');
    }
    expect(() => loadEnv({ ...base, CORS_ADMIN_ORIGINS: 'https://a.example/' })).toThrow('CORS_ADMIN_ORIGINS');
    const prod = { ...base, NODE_ENV: 'production', DB_SSL: 'true' };
    expect(() => loadEnv(prod)).toThrow('CORS_PUBLIC_ORIGINS');
    expect(() => loadEnv({ ...prod, CORS_PUBLIC_ORIGINS: 'http://a.example' })).toThrow('CORS_PUBLIC_ORIGINS');
    expect(loadEnv({ ...prod, CORS_PUBLIC_ORIGINS: SITE }).CORS_PUBLIC_ORIGINS).toEqual([SITE]);
  });

  test('FAST2SMS_API_KEY is optional and its value never appears in errors', () => {
    expect(loadEnv(base).FAST2SMS_API_KEY).toBeUndefined();
    expect(loadEnv({ ...base, FAST2SMS_API_KEY: '' }).FAST2SMS_API_KEY).toBeUndefined();
    const key = ['placeholder', 'sms', 'value'].join('-');
    expect(loadEnv({ ...base, FAST2SMS_API_KEY: key }).FAST2SMS_API_KEY).toBe(key);
    try {
      loadEnv({ ...base, FAST2SMS_API_KEY: key, DB_NAME: 'bad name' });
    } catch (err) {
      expect(err.message).not.toContain(key);
    }
  });

  test('HOST: unset outside production (all interfaces, unchanged); 127.0.0.1 in production', () => {
    const prod = { ...base, NODE_ENV: 'production', DB_SSL: 'true', CORS_PUBLIC_ORIGINS: SITE };
    expect(loadEnv(base).HOST).toBeUndefined();
    expect(loadEnv({ ...base, NODE_ENV: 'test' }).HOST).toBeUndefined();
    expect(loadEnv({ ...base, HOST: '' }).HOST).toBeUndefined(); // empty = unset
    expect(loadEnv(prod).HOST).toBe('127.0.0.1');
    expect(loadEnv({ ...prod, HOST: '' }).HOST).toBe('127.0.0.1');
  });

  test('HOST: an explicit value is kept in every environment', () => {
    const prod = { ...base, NODE_ENV: 'production', DB_SSL: 'true', CORS_PUBLIC_ORIGINS: SITE };
    expect(loadEnv({ ...base, HOST: '127.0.0.1' }).HOST).toBe('127.0.0.1');
    expect(loadEnv({ ...prod, HOST: '0.0.0.0' }).HOST).toBe('0.0.0.0');
    expect(loadEnv({ ...prod, HOST: '::1' }).HOST).toBe('::1');
    expect(loadEnv({ ...base, HOST: 'api.internal' }).HOST).toBe('api.internal');
  });

  test('HOST: invalid values are rejected by name', () => {
    for (const bad of ['127.0.0.1 ; rm', 'http://host', 'a/b']) {
      expect(() => loadEnv({ ...base, HOST: bad })).toThrow('Invalid environment configuration: HOST');
    }
  });

  test('migration credentials are optional, must be set together, and never appear in errors', () => {
    expect(loadEnv(base).DB_MIGRATION_USER).toBeUndefined();
    const both = loadEnv({ ...base, DB_MIGRATION_USER: 'fa_migrator', DB_MIGRATION_PASSWORD: 'migrator-secret-value' });
    expect(both).toMatchObject({ DB_USER: 'app', DB_MIGRATION_USER: 'fa_migrator', DB_MIGRATION_PASSWORD: 'migrator-secret-value' });
    expect(() => loadEnv({ ...base, DB_MIGRATION_USER: 'fa_migrator' })).toThrow('Invalid environment configuration: DB_MIGRATION_PASSWORD');
    let message = '';
    try {
      loadEnv({ ...base, DB_MIGRATION_PASSWORD: 'migrator-secret-value' });
    } catch (err) {
      message = err.message;
    }
    expect(message).toBe('Invalid environment configuration: DB_MIGRATION_USER');
    expect(message).not.toContain('migrator-secret-value');
  });

  test('reads process.env by default', () => {
    const saved = { ...process.env };
    Object.assign(process.env, base);
    try {
      expect(loadEnv().DB_HOST).toBe('db.local');
    } finally {
      for (const k of Object.keys(base)) if (!(k in saved)) delete process.env[k];
    }
  });
});

describe('loadLocalEnvFile', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-env-'));
  const key = 'FA_UNIT_TEST_ONLY_VAR';

  afterEach(() => delete process.env[key]);

  test('loads a local file outside production', () => {
    fs.writeFileSync(path.join(dir, '.env.unit'), `${key}=loaded\nKEEP=from-file\n`);
    const target = { NODE_ENV: 'test', KEEP: 'already-set' };
    expect(loadLocalEnvFile('.env.unit', { cwd: dir, env: target })).toBe(true);
    expect(target[key]).toBe('loaded');
    expect(target.KEEP).toBe('already-set'); // existing values are never overwritten
  });

  test('never loads files in production', () => {
    const target = { NODE_ENV: 'production' };
    expect(loadLocalEnvFile('.env.unit', { cwd: dir, env: target })).toBe(false);
    expect(target[key]).toBeUndefined();
  });

  test('returns false when the file does not exist', () => {
    expect(loadLocalEnvFile('.env.missing', { cwd: dir, env: {} })).toBe(false);
  });

  test('uses defaults when called without arguments', () => {
    expect(typeof loadLocalEnvFile()).toBe('boolean');
  });
});
