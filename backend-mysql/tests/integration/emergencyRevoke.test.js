'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const h = require('./helpers');
const { loadEnv } = require('../../src/config/env');
const { createPool } = require('../../src/config/database');
const { CONFIRM_FLAG, AUDIT_ACTION, EXIT, runRevokeAll, revokeAllCommand } = require('../../src/modules/auth/emergencyRevoke');

const env = loadEnv();
const ROOT = path.join(__dirname, '..', '..');
let knex;
let pool;
let app;

beforeAll(async () => {
  ({ knex, pool } = await h.setupDb());
  app = h.makeApp(pool);
  await h.createUser(pool, { email: 'super@test.local', name: 'Super One', role: 'super_admin' });
  await h.createUser(pool, { email: 'loans@test.local', name: 'Loans Admin', role: 'admin', businesses: ['loans'] });
});

afterAll(async () => {
  await pool.end();
  await knex.destroy();
});

const quiet = () => {
  const lines = [];
  return { lines, log: (m) => lines.push(m), error: (m) => lines.push(m) };
};
const me = (s) => h.as(app, s).get('/auth/me');
const run = (argv, log = quiet()) => runRevokeAll({ env, argv, createPool: () => pool, log });

/** Runs the real npm script entry point with the test database configuration. */
function script(args) {
  return spawnSync(process.execPath, ['scripts/revoke-all-sessions.js', ...args], { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 30000 });
}

describe('emergency revocation of all admin sessions', () => {
  test('dry run and refusals change nothing; the confirmed run ends every session, once, with one audit row', async () => {
    await pool.query('DELETE FROM admin_sessions');
    const a = await h.login(pool, 'super@test.local');
    const b = await h.login(pool, 'loans@test.local');
    const old = await h.login(pool, 'loans@test.local');
    expect((await h.as(app, old).post('/auth/logout')).status).toBe(200);
    const [[{ revoked_at: oldRevokedAt }]] = await pool.query('SELECT revoked_at FROM admin_sessions WHERE revoked_at IS NOT NULL');

    const dry = quiet();
    expect(await run([], dry)).toBe(EXIT.OK);
    expect(dry.lines[0]).toBe('Dry run: 2 admin session(s) not revoked. Nothing was changed.');
    expect(await run([`${CONFIRM_FLAG}=not_this_db`])).toBe(EXIT.REFUSED);
    expect((await me(a)).status).toBe(200);
    expect((await me(b)).status).toBe(200);
    expect(await h.auditRows(pool, AUDIT_ACTION)).toHaveLength(0);

    const done = quiet();
    expect(await run([`${CONFIRM_FLAG}=${env.DB_NAME}`], done)).toBe(EXIT.OK);
    expect(done.lines).toEqual(['Ended 2 admin session(s). Every admin must log in again.']);
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(401);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM admin_sessions WHERE revoked_at IS NULL');
    expect(Number(n)).toBe(0);
    // The session that was already ended keeps its original revocation time; nothing is deleted.
    const [rows] = await pool.query('SELECT revoked_at FROM admin_sessions ORDER BY revoked_at');
    expect(rows).toHaveLength(3);
    expect(rows[0].revoked_at).toEqual(oldRevokedAt);

    const audit = await h.auditRows(pool, AUDIT_ACTION);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ admin_id: null, entity_id: null, changes: { revoked: 2 } });

    // Accounts are untouched: admins can log in again, and a second run finds nothing to end.
    const again = await h.login(pool, 'loans@test.local');
    expect((await me(again)).status).toBe(200);
    expect((await h.as(app, again).post('/auth/logout')).status).toBe(200);
    const second = quiet();
    expect(await run([`${CONFIRM_FLAG}=${env.DB_NAME}`], second)).toBe(EXIT.OK);
    expect(second.lines).toEqual(['Ended 0 admin session(s). Every admin must log in again.']);
    expect(await h.auditRows(pool, AUDIT_ACTION)).toHaveLength(2);
  });

  test('a failure inside the transaction rolls back: no session is ended and no audit row is written', async () => {
    await pool.query('DELETE FROM admin_sessions');
    await pool.query('DELETE FROM audit_logs WHERE action = ?', [AUDIT_ACTION]);
    const a = await h.login(pool, 'super@test.local');
    // Make the audit insert fail after the UPDATE has run, so only a rollback can keep the sessions.
    await pool.query(`ALTER TABLE audit_logs ADD CONSTRAINT ck_test_block CHECK (action <> '${AUDIT_ACTION}')`);
    try {
      const out = quiet();
      const code = await revokeAllCommand({
        argv: [`${CONFIRM_FLAG}=${env.DB_NAME}`],
        loadLocalEnvFile: () => {},
        loadEnv: () => env,
        createPool: (e) => createPool(e),
        log: out,
      });
      expect(code).toBe(EXIT.ERROR);
      expect(out.lines[0]).toMatch(/^Session revocation failed: [A-Z_]+\. Run the dry run to see the current state\.$/);
    } finally {
      await pool.query('ALTER TABLE audit_logs DROP CHECK ck_test_block');
    }
    expect((await me(a)).status).toBe(200);
    expect(await h.auditRows(pool, AUDIT_ACTION)).toHaveLength(0);
  });

  test('the npm script entry point: dry run exits 0, a wrong confirmation exits 2, output has counts only', async () => {
    await pool.query('DELETE FROM admin_sessions');
    await h.login(pool, 'super@test.local');
    const dry = script([]);
    expect([dry.status, dry.stderr]).toEqual([0, '']);
    expect(dry.stdout).toMatch(/^Dry run: 1 admin session\(s\) not revoked\. Nothing was changed\.\n/);
    expect(dry.stdout).not.toMatch(/@|test\.local/);
    const refused = script([`${CONFIRM_FLAG}=wrong`]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toMatch(/^Refused: /);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM admin_sessions WHERE revoked_at IS NULL');
    expect(Number(n)).toBe(1);
  });
});
