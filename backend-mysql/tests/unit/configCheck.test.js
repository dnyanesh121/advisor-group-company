'use strict';

const { runConfigCheck, summary, warnings, checkDatabase } = require('../../src/lib/configCheck');
const { loadEnv } = require('../../src/config/env');

const SECRET = 'Sup3r-secret-value-xyz';
const dev = {
  NODE_ENV: 'development',
  DB_HOST: 'db.internal.example',
  DB_USER: 'app_user_name',
  DB_PASSWORD: SECRET,
  DB_NAME: 'fa_dev',
};
const prod = {
  ...dev,
  NODE_ENV: 'production',
  DB_SSL: 'true',
  TRUST_PROXY: '1',
  CORS_PUBLIC_ORIGINS: 'https://www.example.com',
};

function capture() {
  const lines = [];
  return { lines, out: (l) => lines.push(l), text: () => lines.join('\n') };
}

function fakePool({ rows = [], fail = null, endFails = false } = {}) {
  const pool = {
    query: jest.fn(async (sql) => {
      if (fail) throw fail;
      return sql === 'SELECT 1' ? [[{ 1: 1 }]] : [rows];
    }),
    end: jest.fn(() => (endFails ? Promise.reject(new Error('x')) : Promise.resolve())),
  };
  return { pool, makePool: jest.fn(() => pool) };
}

const TLS_ROWS = [
  { Variable_name: 'Ssl_cipher', Value: 'TLS_AES_256_GCM_SHA384' },
  { Variable_name: 'Ssl_version', Value: 'TLSv1.3' },
];

describe('npm run check:config', () => {
  test('invalid configuration: FAIL with variable names only, exit 1', async () => {
    const c = capture();
    const code = await runConfigCheck({ source: { ...dev, DB_NAME: 'bad name' }, argv: [], out: c.out });
    expect(code).toBe(1);
    expect(c.text()).toBe('FAIL Invalid environment configuration: DB_NAME');
  });

  test('valid configuration: non-secret summary only; database not contacted without --db', async () => {
    const c = capture();
    const { makePool } = fakePool();
    const code = await runConfigCheck({ source: dev, argv: [], out: c.out, makePool });
    expect(code).toBe(0);
    expect(makePool).not.toHaveBeenCalled();
    expect(c.text()).toContain('NODE_ENV=development');
    expect(c.text()).toContain('HOST=(all interfaces)');
    expect(c.text()).toContain('CORS_PUBLIC_ORIGINS=(none)');
    expect(c.text()).toContain('DB_SSL_CA=not set');
    expect(c.text()).toContain('Database not contacted');
    // Never the password, the user name or the database host.
    for (const secret of [SECRET, 'app_user_name', 'db.internal.example']) expect(c.text()).not.toContain(secret);
  });

  test('summary reports presence of optional secrets, never their values', () => {
    const env = loadEnv({ ...dev, FAST2SMS_API_KEY: 'k-123', DB_MIGRATION_USER: 'mig', DB_MIGRATION_PASSWORD: 'mp', DB_SSL_CA: '/etc/ca.pem' });
    const text = summary(env).join('\n');
    expect(text).toContain('FAST2SMS_API_KEY=set');
    expect(text).toContain('DB_MIGRATION_USER/PASSWORD=set');
    expect(text).toContain('DB_SSL_CA=set');
    expect(text).not.toMatch(/k-123|mig\b|mp\b|\/etc\/ca\.pem/);
  });

  test('warnings for the planned AWS setup', () => {
    const w = warnings(
      loadEnv({ ...prod, TRUST_PROXY: '0', PROXY_DIAGNOSTICS: 'true', HOST: '0.0.0.0', DB_MIGRATION_USER: 'm', DB_MIGRATION_PASSWORD: 'p' }),
    );
    expect(w).toHaveLength(4);
    expect(w.join('\n')).toMatch(/TRUST_PROXY=0/);
    expect(w.join('\n')).toMatch(/PROXY_DIAGNOSTICS=true/);
    expect(w.join('\n')).toMatch(/HOST is not a loopback/);
    expect(w.join('\n')).toMatch(/migration credentials/);
    expect(warnings(loadEnv(prod))).toEqual([]); // HOST unset → 127.0.0.1
    expect(warnings(loadEnv({ ...prod, HOST: '::1' }))).toEqual([]);
    expect(warnings(loadEnv({ ...prod, HOST: '127.0.0.1' }))).toEqual([]);
    expect(warnings(loadEnv({ ...dev, HOST: '0.0.0.0' }))).toEqual([]); // development: no advice
  });

  test('warnings are printed after the summary and do not fail the check', async () => {
    const c = capture();
    expect(await runConfigCheck({ source: { ...prod, TRUST_PROXY: '0' }, argv: [], out: c.out })).toBe(0);
    expect(c.lines.filter((l) => l.startsWith('WARN '))).toHaveLength(1);
  });

  test('--db with TLS: SELECT 1 and the TLS version are reported, exit 0', async () => {
    const c = capture();
    const { pool, makePool } = fakePool({ rows: TLS_ROWS });
    const code = await runConfigCheck({ source: prod, argv: ['--db'], out: c.out, makePool });
    expect(code).toBe(0);
    expect(c.text()).toContain('Database reachable (SELECT 1 OK), TLS TLSv1.3 TLS_AES_256_GCM_SHA384');
    expect(pool.end).toHaveBeenCalled();
  });

  test('--db without TLS: exit 1 in production, 0 elsewhere', async () => {
    for (const [source, expected] of [
      [prod, 1],
      [dev, 0],
    ]) {
      const c = capture();
      const { makePool } = fakePool({ rows: [{ Variable_name: 'Ssl_version', Value: '' }] });
      expect(await runConfigCheck({ source, argv: ['--db'], out: c.out, makePool })).toBe(expected);
      expect(c.text()).toContain('connection NOT encrypted');
    }
  });

  test('--db with a TLS version but no cipher reported', async () => {
    const c = capture();
    const { makePool } = fakePool({ rows: [{ Variable_name: 'Ssl_version', Value: 'TLSv1.2' }] });
    expect(await runConfigCheck({ source: prod, argv: ['--db'], out: c.out, makePool })).toBe(0);
    expect(c.lines.at(-1)).toBe('Database reachable (SELECT 1 OK), TLS TLSv1.2');
  });

  test('--db failure: error code only (driver messages can contain host or user), exit 1', async () => {
    const c = capture();
    const err = Object.assign(new Error(`Access denied for user 'app_user_name'@'db.internal.example'`), { code: 'ER_ACCESS_DENIED_ERROR' });
    const { makePool } = fakePool({ fail: err, endFails: true });
    expect(await runConfigCheck({ source: dev, argv: ['--db'], out: c.out, makePool })).toBe(1);
    expect(c.lines.at(-1)).toBe('FAIL database connection: ER_ACCESS_DENIED_ERROR');
    expect(c.text()).not.toMatch(/app_user_name|db\.internal/);
    const { makePool: noCode } = fakePool({ fail: new Error('boom') });
    expect(await checkDatabase(loadEnv(dev), { makePool: noCode })).toEqual({ ok: false, code: 'UNKNOWN' });
    const { makePool: nullErr } = fakePool({ fail: null });
    nullErr.mockImplementation(() => ({ query: () => Promise.reject(null), end: () => Promise.resolve() })); // eslint-disable-line prefer-promise-reject-errors
    expect(await checkDatabase(loadEnv(dev), { makePool: nullErr })).toEqual({ ok: false, code: 'UNKNOWN' });
  });

  test('a DB_UNAVAILABLE error (database deadline wrapper) is reported by its driver cause code', async () => {
    const { databaseUnavailable } = require('../../src/lib/db');
    const wrapped = (code) => () => ({
      query: async () => { throw databaseUnavailable(Object.assign(new Error('x'), code ? { code } : {})); },
      end: async () => {},
    });
    expect(await checkDatabase(loadEnv(dev), { makePool: wrapped('HANDSHAKE_SSL_ERROR') })).toEqual({ ok: false, code: 'HANDSHAKE_SSL_ERROR' });
    expect(await checkDatabase(loadEnv(dev), { makePool: wrapped(undefined) })).toEqual({ ok: false, code: 'DB_UNAVAILABLE' });
  });

  test('default pool factory: an unreachable database is reported by code', async () => {
    const env = loadEnv({ ...dev, DB_HOST: '127.0.0.1', DB_PORT: '1' });
    const r = await checkDatabase(env);
    expect(r.ok).toBe(false);
    expect(r.code).toEqual(expect.any(String));
  });

  test('defaults: reads process.env and prints with console.log', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect([0, 1]).toContain(await runConfigCheck());
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  test('DB_HOST that is not a plain host name: WARN without the value; exit 0 (never blocks)', async () => {
    const url = 'mysql://app_user_name:Sup3r-secret-value-xyz@db.internal.example:4000/fa_dev';
    for (const env of [prod, dev]) {
      const c = capture();
      const code = await runConfigCheck({ source: { ...env, DB_HOST: url }, argv: [], out: c.out });
      expect(code).toBe(0);
      expect(c.text()).toContain('WARN DB_HOST is not a plain host name');
      for (const secret of [SECRET, 'app_user_name', 'db.internal.example', 'mysql://', 'fa_dev:']) expect(c.text()).not.toContain(secret);
    }
  });

  test('B11: check:config refuses an IP-address DB_HOST with TLS, naming the variable only', async () => {
    const c = capture();
    const code = await runConfigCheck({ source: { ...prod, DB_HOST: '10.0.1.5' }, argv: ['--db'], out: c.out });
    expect(code).toBe(1);
    expect(c.text()).toBe('FAIL Invalid environment configuration: DB_HOST');
    expect(c.text()).toContain('DB_HOST');
    expect(c.text()).not.toContain('10.0.1.5');
  });

  test('plain TiDB and RDS host names give no DB_HOST warning', () => {
    for (const host of ['gateway01.ap-southeast-1.prod.aws.tidbcloud.com', 'fa-db.abc123xyz.ap-south-1.rds.amazonaws.com']) {
      const w = warnings(loadEnv({ ...prod, DB_HOST: host, DB_PORT: '4000' }));
      expect(w.some((l) => l.startsWith('DB_HOST'))).toBe(false);
    }
  });
});
