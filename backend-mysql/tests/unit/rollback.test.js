'use strict';

const {
  INITIAL_SCHEMA_MIGRATION,
  CONFIRM_FLAG,
  EXIT,
  isLoopbackHost,
  protectionReasons,
  isProtectedTarget,
  requireExplicitNodeEnv,
  confirmationFrom,
  checkConfirmation,
  checkBatch,
  runRollback,
  rollbackCommand,
  runCli,
  assertKnexCliAllowed,
} = require('../../src/db/rollback');

// Disposable local target: development, loopback host, no TLS.
const DEV = { NODE_ENV: 'development', DB_NAME: 'fa_dev', DB_HOST: '127.0.0.1', DB_SSL: false };
const PROD = { NODE_ENV: 'production', DB_NAME: 'fa_prod', DB_HOST: 'prod-db.example.internal', DB_SSL: true };
// Protected even though NODE_ENV is not production:
const DEV_TLS = { ...DEV, DB_SSL: true };
const DEV_REMOTE = { ...DEV, DB_HOST: '10.0.5.20' };
const LATER = '20270101000001_later_change.js';

function fakeLog() {
  const lines = [];
  return { lines, log: (m) => lines.push(['log', m]), error: (m) => lines.push(['error', m]) };
}

/** A minimal Knex stand-in: knex_migrations rows, migrate.down and destroy. */
function fakeKnex({ hasTable = true, rows = [], downFails = false } = {}) {
  const downs = [];
  const knex = {
    downs,
    destroyed: false,
    schema: { hasTable: jest.fn(async () => hasTable) },
    raw: jest.fn(async () => [rows]),
    migrate: {
      down: jest.fn(async ({ name }) => {
        if (downFails) throw Object.assign(new Error('secret detail'), { code: 'ER_TEST' });
        downs.push(name);
      }),
    },
    destroy: jest.fn(async () => {
      knex.destroyed = true;
    }),
  };
  return knex;
}

describe('target classification (H1)', () => {
  test('loopback literals are local; everything else is not', () => {
    for (const h of ['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '127.255.255.255', '::1', '[::1]', ' 127.0.0.1 ']) {
      expect(isLoopbackHost(h)).toBe(true);
    }
    for (const h of ['10.0.5.20', '0.0.0.0', 'db.internal', 'localhost.example.com', '127.0.0.1.nip.io', '127.0.0.256', '128.0.0.1', '::2', '', undefined, null]) {
      expect(isLoopbackHost(h)).toBe(false);
    }
  });

  test('protected: production, TLS, or a non-local host; the database name plays no part', () => {
    expect(protectionReasons(DEV)).toEqual([]);
    expect(isProtectedTarget({ ...DEV, DB_NAME: 'anything_test' })).toBe(false);
    expect(isProtectedTarget({ ...DEV_REMOTE, DB_NAME: 'fa_test' })).toBe(true); // a _test name does not unprotect
    expect(protectionReasons(DEV_TLS)).toEqual(['DB_SSL=true']);
    expect(protectionReasons(DEV_REMOTE)).toEqual(['DB_HOST is not a local loopback address']);
    expect(protectionReasons({ ...DEV, NODE_ENV: 'production' })).toEqual(['NODE_ENV=production']);
    expect(protectionReasons(PROD)).toHaveLength(3);
  });

  test('migration commands require an explicit, exact NODE_ENV', () => {
    for (const bad of [{}, { NODE_ENV: '' }, { NODE_ENV: 'prod' }, { NODE_ENV: 'Production' }, { NODE_ENV: 'production ' }, { NODE_ENV: 'dev' }]) {
      expect(() => requireExplicitNodeEnv(bad)).toThrow('NODE_ENV to be set explicitly');
    }
    for (const ok of ['development', 'test', 'production']) {
      expect(() => requireExplicitNodeEnv({ NODE_ENV: ok })).not.toThrow();
    }
  });

  test('requireExplicitNodeEnv reads process.env by default', () => {
    expect(() => requireExplicitNodeEnv()).not.toThrow(); // jest sets NODE_ENV=test
  });
});

describe('confirmation', () => {
  test('reads the flag value', () => {
    expect(confirmationFrom([`${CONFIRM_FLAG}=fa_prod`])).toBe('fa_prod');
    expect(confirmationFrom(['--other'])).toBeNull();
    expect(confirmationFrom([`${CONFIRM_FLAG}=`])).toBe('');
  });

  test('TLS or non-local targets need confirmation even outside production', () => {
    for (const env of [DEV_TLS, DEV_REMOTE]) {
      const r = checkConfirmation(env, []);
      expect(r.allowed).toBe(false);
      expect(r.reason).toContain('protected database');
      expect(checkConfirmation(env, [`${CONFIRM_FLAG}=fa_dev`])).toEqual({ allowed: true });
    }
  });

  test('a disposable local target needs no confirmation', () => {
    expect(checkConfirmation(DEV, [])).toEqual({ allowed: true });
    expect(checkConfirmation({ ...DEV, NODE_ENV: 'test', DB_NAME: 'x_test' }, [])).toEqual({ allowed: true });
  });

  test('production refuses without the flag', () => {
    const r = checkConfirmation(PROD, []);
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain('disabled on a protected database');
    expect(r.reason).toContain(CONFIRM_FLAG);
  });

  test('production refuses a wrong or empty database name', () => {
    expect(checkConfirmation(PROD, [`${CONFIRM_FLAG}=fa_dev`]).allowed).toBe(false);
    expect(checkConfirmation(PROD, [`${CONFIRM_FLAG}=`]).allowed).toBe(false);
    expect(checkConfirmation(PROD, ['--confirm-production-rollback', 'fa_prod']).allowed).toBe(false);
  });

  test('production accepts the exact database name', () => {
    expect(checkConfirmation(PROD, [`${CONFIRM_FLAG}=fa_prod`])).toEqual({ allowed: true });
  });
});

describe('batch check', () => {
  test('production never rolls back a batch containing the initial schema', () => {
    const r = checkBatch(PROD, ['20261206000001_drop_legacy_mongo_id.js', INITIAL_SCHEMA_MIGRATION]);
    expect(r.allowed).toBe(false);
    expect(r.reason).toContain(INITIAL_SCHEMA_MIGRATION);
  });

  test('TLS or non-local targets also never roll back the initial schema', () => {
    expect(checkBatch(DEV_TLS, [INITIAL_SCHEMA_MIGRATION]).allowed).toBe(false);
    expect(checkBatch(DEV_REMOTE, [INITIAL_SCHEMA_MIGRATION]).allowed).toBe(false);
  });

  test('production allows a later batch; development allows any batch', () => {
    expect(checkBatch(PROD, [LATER])).toEqual({ allowed: true });
    expect(checkBatch(DEV, [INITIAL_SCHEMA_MIGRATION])).toEqual({ allowed: true });
  });
});

describe('runRollback', () => {
  test('production without confirmation is refused before any connection', async () => {
    const createKnex = jest.fn();
    const log = fakeLog();
    expect(await runRollback({ env: PROD, argv: [], createKnex, log })).toBe(EXIT.REFUSED);
    expect(createKnex).not.toHaveBeenCalled();
    expect(log.lines[0][0]).toBe('error');
  });

  test('production with confirmation but the initial schema in the batch is refused, nothing changed', async () => {
    const knex = fakeKnex({ rows: [{ name: INITIAL_SCHEMA_MIGRATION, batch: 1 }] });
    const code = await runRollback({ env: PROD, argv: [`${CONFIRM_FLAG}=fa_prod`], createKnex: () => knex, log: fakeLog() });
    expect(code).toBe(EXIT.REFUSED);
    expect(knex.migrate.down).not.toHaveBeenCalled();
    expect(knex.destroyed).toBe(true);
  });

  test('production with confirmation rolls back exactly the last batch, newest first', async () => {
    const knex = fakeKnex({ rows: [{ name: 'b.js', batch: '3' }, { name: 'a.js', batch: '3' }] });
    const log = fakeLog();
    const code = await runRollback({ env: PROD, argv: [`${CONFIRM_FLAG}=fa_prod`], createKnex: () => knex, log });
    expect(code).toBe(EXIT.OK);
    expect(knex.downs).toEqual(['b.js', 'a.js']);
    expect(log.lines.at(-1)[1]).toContain('batch 3 rolled back (2 migration(s))');
    expect(knex.destroyed).toBe(true);
  });

  test('development rolls back without confirmation', async () => {
    const knex = fakeKnex({ rows: [{ name: INITIAL_SCHEMA_MIGRATION, batch: 1 }] });
    expect(await runRollback({ env: DEV, createKnex: () => knex, log: fakeLog() })).toBe(EXIT.OK);
    expect(knex.downs).toEqual([INITIAL_SCHEMA_MIGRATION]);
  });

  test('nothing to do when the migrations table is missing or empty', async () => {
    for (const knex of [fakeKnex({ hasTable: false }), fakeKnex({ rows: [] })]) {
      const log = fakeLog();
      expect(await runRollback({ env: DEV, createKnex: () => knex, log })).toBe(EXIT.OK);
      expect(log.lines[0][1]).toContain('Nothing to roll back');
      expect(knex.migrate.down).not.toHaveBeenCalled();
      expect(knex.destroyed).toBe(true);
    }
  });

  test('a failure exits 1, logs only the error code and still closes the connection', async () => {
    const knex = fakeKnex({ rows: [{ name: 'a.js', batch: 2 }], downFails: true });
    const log = fakeLog();
    expect(await runRollback({ env: DEV, createKnex: () => knex, log })).toBe(EXIT.ERROR);
    expect(log.lines.at(-1)).toEqual(['error', 'Rollback failed: ER_TEST']);
    expect(JSON.stringify(log.lines)).not.toContain('secret detail');
    expect(knex.destroyed).toBe(true);
  });

  test('a failure without a code reports the error class, or a generic word', async () => {
    const plain = fakeKnex({ rows: [{ name: 'a.js', batch: 2 }] });
    plain.migrate.down = jest.fn(async () => {
      throw new TypeError('x');
    });
    const log = fakeLog();
    expect(await runRollback({ env: DEV, createKnex: () => plain, log })).toBe(EXIT.ERROR);
    expect(log.lines.at(-1)[1]).toBe('Rollback failed: TypeError');

    const odd = fakeKnex({ rows: [{ name: 'a.js', batch: 2 }] });
    odd.migrate.down = jest.fn(async () => {
      throw null; // eslint-disable-line no-throw-literal
    });
    const log2 = fakeLog();
    expect(await runRollback({ env: DEV, createKnex: () => odd, log: log2 })).toBe(EXIT.ERROR);
    expect(log2.lines.at(-1)[1]).toBe('Rollback failed: error');
  });

  test('uses console by default', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await runRollback({ env: PROD, createKnex: jest.fn() })).toBe(EXIT.REFUSED);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe('raw Knex CLI guard (knexfile.js)', () => {
  test('production refuses migrate:rollback and migrate:down', () => {
    for (const cmd of ['migrate:rollback', 'migrate:down']) {
      expect(() => assertKnexCliAllowed(['node', 'knex', cmd, '--all'], PROD)).toThrow(/disabled on a protected database/);
      expect(() => assertKnexCliAllowed(['node', 'knex', cmd], DEV_TLS)).toThrow(/DB_SSL=true/);
      expect(() => assertKnexCliAllowed(['node', 'knex', cmd], DEV_REMOTE)).toThrow(/not a local loopback/);
    }
  });

  test('production still allows migrate:latest and migrate:list', () => {
    for (const cmd of ['migrate:latest', 'migrate:list', 'migrate:up']) {
      expect(() => assertKnexCliAllowed(['node', 'knex', cmd], PROD)).not.toThrow();
    }
  });

  test('a disposable local target is not blocked', () => {
    expect(() => assertKnexCliAllowed(['node', 'knex', 'migrate:rollback'], DEV)).not.toThrow();
  });
});

describe('setup errors (L1)', () => {
  test('createKnex throwing is caught: exit 1, code only, nothing to destroy', async () => {
    const log = fakeLog();
    const createKnex = () => {
      throw Object.assign(new Error('ENOENT: no such file or directory, open /etc/fa/rds-ca.pem'), { code: 'ENOENT' });
    };
    expect(await runRollback({ env: DEV, createKnex, log })).toBe(EXIT.ERROR);
    expect(log.lines).toEqual([['error', 'Rollback failed: ENOENT']]);
    expect(JSON.stringify(log.lines)).not.toContain('/etc/fa');
  });

  test('a failing destroy() does not mask the result', async () => {
    const knex = fakeKnex({ rows: [] });
    knex.destroy = jest.fn().mockRejectedValue(new Error('pool closed'));
    expect(await runRollback({ env: DEV, createKnex: () => knex, log: fakeLog() })).toBe(EXIT.OK);
    expect(knex.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('rollbackCommand (the npm script)', () => {
  const deps = (overrides = {}) => ({
    argv: [],
    loadLocalEnvFile: jest.fn(),
    // Only NODE_ENV comes from the source: the rest of the target is the fixed DEV fixture, so the
    // tests never inherit raw shell or CI variables (e.g. DB_SSL="false", a non-empty string).
    loadEnv: jest.fn((source) => ({ ...DEV, NODE_ENV: source.NODE_ENV })),
    createKnexFor: jest.fn(() => fakeKnex({ rows: [] })),
    log: fakeLog(),
    ...overrides,
  });

  test('missing or ambiguous NODE_ENV is refused before configuration or connection', async () => {
    for (const source of [{ DB_HOST: '127.0.0.1' }, { NODE_ENV: 'prod' }, { NODE_ENV: '' }]) {
      const d = deps({ source });
      expect(await rollbackCommand(d)).toBe(EXIT.REFUSED);
      expect(d.loadLocalEnvFile).toHaveBeenCalledTimes(1); // .env is read first (local workflow)
      expect(d.loadEnv).not.toHaveBeenCalled();
      expect(d.createKnexFor).not.toHaveBeenCalled();
      expect(d.log.lines[0][1]).toContain('NODE_ENV to be set explicitly');
    }
  });

  test('protected targets are refused before any connection', async () => {
    for (const target of [{ DB_SSL: true }, { DB_HOST: 'db.example.internal' }, { NODE_ENV: 'production' }]) {
      const d = deps({ source: { NODE_ENV: 'development' }, loadEnv: () => ({ ...DEV, ...target }) });
      expect(await rollbackCommand(d)).toBe(EXIT.REFUSED);
      expect(d.createKnexFor).not.toHaveBeenCalled();
    }
  });

  test('a disposable local target proceeds to the guarded rollback', async () => {
    const d = deps({ source: { NODE_ENV: 'test' } });
    expect(await rollbackCommand(d)).toBe(EXIT.OK);
    expect(d.createKnexFor).toHaveBeenCalledTimes(1);
  });

  test('invalid configuration exits 1 with variable names only', async () => {
    const d = deps({
      source: { NODE_ENV: 'development' },
      loadEnv: () => {
        throw new Error('Invalid environment configuration: DB_PASSWORD');
      },
    });
    expect(await rollbackCommand(d)).toBe(EXIT.ERROR);
    expect(d.log.lines).toEqual([['error', 'Invalid environment configuration: DB_PASSWORD']]);
  });

  test('an unexpected error is reported by code only', async () => {
    const d = deps({
      source: { NODE_ENV: 'development' },
      loadLocalEnvFile: () => {
        throw Object.assign(new Error('EACCES: permission denied, open /srv/app/.env'), { code: 'EACCES' });
      },
    });
    expect(await rollbackCommand(d)).toBe(EXIT.ERROR);
    expect(d.log.lines).toEqual([['error', 'Rollback failed: EACCES']]);
  });

  test('defaults: process.env and console', async () => {
    const spy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const restoreNodeEnv = jest.replaceProperty(process.env, 'NODE_ENV', 'test');
    try {
      const d = deps();
      delete d.log;
      expect(await rollbackCommand(d)).toBe(EXIT.OK);
      expect(d.loadEnv).toHaveBeenCalledWith(process.env); // the default source
      expect(spy).toHaveBeenCalled(); // the default log
    } finally {
      restoreNodeEnv.restore();
      spy.mockRestore();
    }
  });
});

describe('runCli (top-level handler)', () => {
  test('sets the exit code from the command', async () => {
    const proc = {};
    await runCli({ command: async () => EXIT.REFUSED, proc, log: fakeLog() });
    expect(proc.exitCode).toBe(EXIT.REFUSED);
  });

  test('a thrown error becomes exit 1 with a code-only message and no stack', async () => {
    const proc = {};
    const log = fakeLog();
    const err = Object.assign(new Error('connect to mysql://fa_migrator:hunter2@db/fa_prod failed'), { code: 'ECONNREFUSED' });
    await runCli({ command: () => { throw err; }, proc, log });
    expect(proc.exitCode).toBe(EXIT.ERROR);
    expect(log.lines).toEqual([['error', 'Rollback failed: ECONNREFUSED']]);
    expect(JSON.stringify(log.lines)).not.toMatch(/hunter2|mysql:\/\/|at /);
  });

  test('defaults to process and console', async () => {
    const saved = process.exitCode;
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await runCli({ command: () => Promise.reject(null) });
    expect(process.exitCode).toBe(EXIT.ERROR);
    expect(spy).toHaveBeenCalledWith('Rollback failed: error');
    process.exitCode = saved;
    spy.mockRestore();
  });
});
