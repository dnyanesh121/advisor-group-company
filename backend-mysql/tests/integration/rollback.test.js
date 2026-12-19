'use strict';

/**
 * Guarded rollback against the disposable test database (DB_NAME must end in _test; see
 * setupEnv.js). Exercises the real migrations and the real command-line entry points.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const knexFactory = require('knex');
const { loadEnv } = require('../../src/config/env');
const { buildKnexConfig, buildMigrationKnexConfig } = require('../../src/config/database');
const { runRollback, INITIAL_SCHEMA_MIGRATION, CONFIRM_FLAG, EXIT } = require('../../src/db/rollback');
const { resetTestDatabase } = require('./resetDb');

const ROOT = path.join(__dirname, '..', '..');
const DROP_LEGACY = '20261206000001_drop_legacy_mongo_id.js';
const REQUIRED_FIELDS = '20261207000001_enquiry_required_fields_audit_indexes.js';
const env = loadEnv();
const asProduction = { ...env, NODE_ENV: 'production' };
let knex;

const silent = { log: () => {}, error: () => {} };
const createKnex = () => knexFactory(buildMigrationKnexConfig(env));

async function applied() {
  const [rows] = await knex.raw('SELECT name, batch FROM knex_migrations ORDER BY id');
  return rows.map((r) => `${r.batch}:${r.name}`);
}
async function hasLegacyColumn() {
  const [rows] = await knex.raw("SHOW COLUMNS FROM enquiries LIKE 'legacy_mongo_id'");
  return rows.length === 1;
}

/** Runs a command in the backend folder; resolves with exit code and output. */
function run(args, extraEnv = {}, { cwd = ROOT } = {}) {
  // A value of undefined removes the variable from the child's environment.
  const childEnv = { ...process.env, ...extraEnv };
  for (const [k, v] of Object.entries(extraEnv)) if (v === undefined) delete childEnv[k];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => resolve({ code, out }));
  });
}

/** A valid production configuration that points at a port where nothing listens. */
// DB_HOST is a name, not an IP address: with DB_SSL=true an IP is refused by the config (B11).
const PRODUCTION_ENV = {
  NODE_ENV: 'production',
  DB_HOST: 'localhost',
  DB_PORT: '1',
  DB_USER: 'not_used',
  DB_PASSWORD: 'not-used-placeholder',
  DB_NAME: 'fa_prod',
  DB_SSL: 'true',
  DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'false',
  SESSION_COOKIE_NAME: '__Host-fa_admin_sid',
  CORS_PUBLIC_ORIGINS: 'https://www.example.com',
};

beforeAll(async () => {
  knex = knexFactory(buildKnexConfig(env));
  await resetTestDatabase(knex, env.DB_NAME);
});

afterAll(async () => {
  await resetTestDatabase(knex, env.DB_NAME); // leave the test database fully migrated
  await knex.destroy();
});

describe('guarded rollback (src/db/rollback.js) on the test database', () => {
  jest.setTimeout(30_000);

  test('fresh database: all four migrations are batch 1', async () => {
    expect(await applied()).toEqual([
      `1:${INITIAL_SCHEMA_MIGRATION}`,
      '1:20261205000002_reference_data.js',
      `1:${DROP_LEGACY}`,
      `1:${REQUIRED_FIELDS}`,
    ]);
  });

  test('production without confirmation is refused and nothing changes', async () => {
    const before = await applied();
    expect(await runRollback({ env: asProduction, argv: [], createKnex, log: silent })).toBe(EXIT.REFUSED);
    expect(await applied()).toEqual(before);
  });

  test('production with a wrong database name is refused and nothing changes', async () => {
    const before = await applied();
    const code = await runRollback({ env: asProduction, argv: [`${CONFIRM_FLAG}=other_db`], createKnex, log: silent });
    expect(code).toBe(EXIT.REFUSED);
    expect(await applied()).toEqual(before);
  });

  test('production never rolls back the batch holding the initial schema, even when confirmed', async () => {
    const before = await applied();
    const code = await runRollback({ env: asProduction, argv: [`${CONFIRM_FLAG}=${env.DB_NAME}`], createKnex, log: silent });
    expect(code).toBe(EXIT.REFUSED);
    expect(await applied()).toEqual(before);
    expect(await hasLegacyColumn()).toBe(false);
  });

  test('production with confirmation rolls back a later batch only', async () => {
    // Make the last migration its own batch 2 (development rollback of it, then migrate again).
    await knex.migrate.down({ name: DROP_LEGACY });
    await knex.migrate.latest();
    expect((await applied()).at(-1)).toBe(`2:${DROP_LEGACY}`);

    const code = await runRollback({ env: asProduction, argv: [`${CONFIRM_FLAG}=${env.DB_NAME}`], createKnex, log: silent });
    expect(code).toBe(EXIT.OK);
    expect(await applied()).toEqual([`1:${INITIAL_SCHEMA_MIGRATION}`, '1:20261205000002_reference_data.js', `1:${REQUIRED_FIELDS}`]);
    expect(await hasLegacyColumn()).toBe(true); // down() of the drop migration restored the column
  });

  test('the normal migrate command re-applies it', async () => {
    await knex.migrate.latest();
    expect((await applied()).at(-1)).toBe(`2:${DROP_LEGACY}`);
    expect(await hasLegacyColumn()).toBe(false);
  });

  test('development rolls back one batch at a time, without confirmation', async () => {
    expect(await runRollback({ env, createKnex, log: silent })).toBe(EXIT.OK); // batch 2 only
    expect(await applied()).toEqual([`1:${INITIAL_SCHEMA_MIGRATION}`, '1:20261205000002_reference_data.js', `1:${REQUIRED_FIELDS}`]);
    expect(await runRollback({ env, createKnex, log: silent })).toBe(EXIT.OK); // batch 1
    expect(await applied()).toEqual([]);
    const [tables] = await knex.raw("SHOW TABLES LIKE 'enquiries'");
    expect(tables).toHaveLength(0);
  });

  test('nothing left to roll back exits 0', async () => {
    expect(await runRollback({ env, createKnex, log: silent })).toBe(EXIT.OK);
    await knex.migrate.latest();
  });
});

describe('command-line entry points', () => {
  jest.setTimeout(30_000);

  test('npm run migrate:rollback no longer uses --all', () => {
    const pkg = require('../../package.json');
    expect(pkg.scripts['migrate:rollback']).toBe('node scripts/migrate-rollback.js');
    expect(JSON.stringify(pkg.scripts)).not.toContain('--all');
    expect(pkg.scripts.migrate).toBe('knex --knexfile knexfile.js migrate:latest'); // unchanged
  });

  test('production: refused before connecting (exit 2), with and without a wrong confirmation', async () => {
    for (const args of [[], [`${CONFIRM_FLAG}=wrong`]]) {
      const { code, out } = await run(['scripts/migrate-rollback.js', ...args], PRODUCTION_ENV);
      expect(code).toBe(2); // a connection attempt to port 1 would have exited 1
      expect(out).toMatch(/Refused:/);
      expect(out).not.toContain('not-used-placeholder');
    }
  });

  test('production: raw `knex migrate:rollback --all` and `migrate:down` are refused by knexfile.js', async () => {
    const knexBin = require.resolve('knex/bin/cli.js');
    for (const cmd of [['migrate:rollback', '--all'], ['migrate:down']]) {
      const { code, out } = await run([knexBin, '--knexfile', 'knexfile.js', ...cmd], PRODUCTION_ENV);
      expect(code).not.toBe(0);
      expect(out).toContain('is disabled on a protected database');
    }
  });

  test('test database: the script rolls back one batch and migrate re-applies it', async () => {
    await knex.migrate.down({ name: DROP_LEGACY });
    await knex.migrate.latest(); // drop migration alone in the last batch
    const { code, out } = await run(['scripts/migrate-rollback.js']);
    expect(code).toBe(0);
    expect(out).toContain(`Rolled back ${DROP_LEGACY}`);
    expect(await hasLegacyColumn()).toBe(true);
    const migrate = await run([require.resolve('knex/bin/cli.js'), '--knexfile', 'knexfile.js', 'migrate:latest']);
    expect(migrate.code).toBe(0);
    expect(await hasLegacyColumn()).toBe(false);
  });

  test('knexfile.js connects with DB_MIGRATION_USER when set, DB_USER otherwise', async () => {
    const knexBin = require.resolve('knex/bin/cli.js');
    const ok = await run([knexBin, '--knexfile', 'knexfile.js', 'migrate:list']);
    expect(ok.code).toBe(0);
    // A migration account that does not exist: the migration command must use it (and fail),
    // proving it does not silently use DB_USER.
    const denied = await run([knexBin, '--knexfile', 'knexfile.js', 'migrate:list'], {
      DB_MIGRATION_USER: 'fa_no_such_migrator',
      DB_MIGRATION_PASSWORD: 'wrong-placeholder-password',
    });
    expect(denied.code).not.toBe(0);
    expect(denied.out).toMatch(/fa_no_such_migrator|ER_ACCESS_DENIED_ERROR|Access denied/);
    expect(denied.out).not.toContain('wrong-placeholder-password');
  });
});

describe('H1: missing NODE_ENV and protected targets (command level, refused before connecting)', () => {
  jest.setTimeout(30_000);
  const SCRIPT = path.join(ROOT, 'scripts', 'migrate-rollback.js');
  const KNEX = require.resolve('knex/bin/cli.js');
  // Run the script from an empty folder, so no local .env file can supply NODE_ENV.
  const EMPTY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-rollback-'));
  // Port 1: nothing listens. Reaching the database would fail with exit 1, not 2.
  // "localhost" (a loopback name): several cases add DB_SSL=true, which refuses an IP DB_HOST (B11).
  const LOCAL_CLOSED = { DB_HOST: 'localhost', DB_PORT: '1', DB_NAME: 'fa_target', DB_SSL: 'false' };
  const hasLocalDotEnv = fs.existsSync(path.join(ROOT, '.env'));

  afterAll(() => fs.rmSync(EMPTY_DIR, { recursive: true, force: true }));

  test('script: missing NODE_ENV is refused (exit 2) without connecting', async () => {
    const { code, out } = await run([SCRIPT], { ...LOCAL_CLOSED, NODE_ENV: undefined }, { cwd: EMPTY_DIR });
    expect(code).toBe(2);
    expect(out).toContain('NODE_ENV to be set explicitly');
  });

  test('script: NODE_ENV=prod (ambiguous) is refused (exit 2)', async () => {
    const { code, out } = await run([SCRIPT], { ...LOCAL_CLOSED, NODE_ENV: 'prod' }, { cwd: EMPTY_DIR });
    expect(code).toBe(2);
    expect(out).toContain('NODE_ENV to be set explicitly');
  });

  test('script: DB_SSL=true outside production is protected: refused without confirmation', async () => {
    const { code, out } = await run([SCRIPT], { ...LOCAL_CLOSED, NODE_ENV: 'development', DB_SSL: 'true' }, { cwd: EMPTY_DIR });
    expect(code).toBe(2);
    expect(out).toContain('DB_SSL=true');
  });

  test('script: non-loopback DB_HOST outside production is protected: refused without confirmation', async () => {
    const { code, out } = await run([SCRIPT], { ...LOCAL_CLOSED, NODE_ENV: 'development', DB_HOST: 'db.example.invalid' }, { cwd: EMPTY_DIR });
    expect(code).toBe(2);
    expect(out).toContain('not a local loopback address');
  });

  test('script: with the exact confirmation it only then tries to connect, and reports a code without stack or secrets', async () => {
    const { code, out } = await run(
      [SCRIPT, `${CONFIRM_FLAG}=fa_target`],
      { ...LOCAL_CLOSED, NODE_ENV: 'development', DB_SSL: 'true', DB_PASSWORD: 'runtime-placeholder-pw', DB_MIGRATION_USER: 'fa_mig', DB_MIGRATION_PASSWORD: 'migration-placeholder-pw' },
      { cwd: EMPTY_DIR },
    );
    expect(code).toBe(1); // got past the guard, then failed to connect to the closed port
    // Only safe lines: Knex's label (no message, host or stack) and our code-only summary.
    const lines = out.trim().split('\n');
    expect(lines.at(-1)).toMatch(/^Rollback failed: [A-Z_]+$/);
    for (const line of lines) expect(line).toMatch(/^(knex warning: [A-Za-z ]+|Rollback failed: [A-Z_]+)$/);
    expect(out).not.toMatch(/placeholder-pw|localhost|127\.0\.0\.1|\bat /);
  });

  test('script: a setup error (missing CA file) is reported by code only', async () => {
    const { code, out } = await run(
      [SCRIPT, `${CONFIRM_FLAG}=fa_target`],
      { ...LOCAL_CLOSED, NODE_ENV: 'development', DB_SSL: 'true', DB_SSL_CA: '/nonexistent/fa-ca.pem' },
      { cwd: EMPTY_DIR },
    );
    expect(code).toBe(1);
    expect(out.trim()).toBe('Rollback failed: ENOENT');
  });

  test('script: a disposable local test target still works (nothing pending to break)', async () => {
    // Uses the real test database settings; the last batch is rolled back and re-applied.
    const { code } = await run([SCRIPT], {}, { cwd: EMPTY_DIR });
    expect(code).toBe(0);
    await knex.migrate.latest();
  });

  test('raw knex rollback on a TLS or non-local target is refused by knexfile.js, outside production too', async () => {
    for (const target of [{ DB_SSL: 'true' }, { DB_HOST: 'db.example.invalid' }]) {
      const { code, out } = await run([KNEX, '--knexfile', 'knexfile.js', 'migrate:rollback', '--all'], { ...LOCAL_CLOSED, NODE_ENV: 'development', ...target });
      expect(code).not.toBe(0);
      expect(out).toContain('is disabled on a protected database');
    }
  });

  (hasLocalDotEnv ? test.skip : test)('raw knex commands refuse to run without NODE_ENV', async () => {
    for (const cmd of [['migrate:rollback', '--all'], ['migrate:list'], ['migrate:latest']]) {
      const { code, out } = await run([KNEX, '--knexfile', 'knexfile.js', ...cmd], { ...LOCAL_CLOSED, NODE_ENV: undefined });
      expect(code).not.toBe(0);
      expect(out).toContain('NODE_ENV to be set explicitly');
    }
  });
});
