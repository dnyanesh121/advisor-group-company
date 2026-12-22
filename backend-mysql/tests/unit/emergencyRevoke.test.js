'use strict';

const { CONFIRM_FLAG, EXIT, confirmationFrom, runRevokeAll, revokeAllCommand } = require('../../src/modules/auth/emergencyRevoke');

const env = { DB_NAME: 'advisor_group_company' };

function quietLog() {
  const lines = [];
  return { lines, log: (m) => lines.push(m), error: (m) => lines.push(m) };
}

function fakePool({ count = '0', fail = null } = {}) {
  const queries = [];
  return {
    queries,
    ended: false,
    async query(sql) {
      queries.push(sql);
      if (fail) throw fail;
      return [[{ n: count }]];
    },
    async end() {
      this.ended = true;
    },
  };
}

describe('confirmationFrom', () => {
  test('absent → null; bare flag → empty string; value → value', () => {
    expect(confirmationFrom([])).toBeNull();
    expect(confirmationFrom(['--other'])).toBeNull();
    expect(confirmationFrom([CONFIRM_FLAG])).toBe('');
    expect(confirmationFrom([`${CONFIRM_FLAG}=`])).toBe('');
    expect(confirmationFrom([`${CONFIRM_FLAG}=advisor_group_company`])).toBe('advisor_group_company');
  });
});

describe('runRevokeAll', () => {
  test.each([[`${CONFIRM_FLAG}=wrong_db`], [CONFIRM_FLAG], [`${CONFIRM_FLAG}=`], [`${CONFIRM_FLAG}=ADVISOR_GROUP_COMPANY`]])(
    'a wrong or empty confirmation (%s) is refused before any database connection',
    async (arg) => {
      const createPool = jest.fn();
      const out = quietLog();
      expect(await runRevokeAll({ env, argv: [arg], createPool, log: out })).toBe(EXIT.REFUSED);
      expect(createPool).not.toHaveBeenCalled();
      expect(out.lines.join('\n')).toMatch(/Refused: .*must name the configured database \(DB_NAME\)\. Nothing was changed\./);
      expect(out.lines.join('\n')).not.toContain('advisor_group_company');
    },
  );

  test('without the flag it is a dry run: one SELECT, counts only, nothing changed', async () => {
    const pool = fakePool({ count: '3' });
    const out = quietLog();
    expect(await runRevokeAll({ env, argv: [], createPool: () => pool, log: out })).toBe(EXIT.OK);
    expect(pool.queries).toEqual(['SELECT COUNT(*) AS n FROM admin_sessions WHERE revoked_at IS NULL']);
    expect(out.lines[0]).toBe('Dry run: 3 admin session(s) not revoked. Nothing was changed.');
    expect(out.lines[1]).toBe(`To end all of them: npm run sessions:revoke-all -- ${CONFIRM_FLAG}=<database name>`);
  });
});

describe('revokeAllCommand (the npm script)', () => {
  const deps = (over = {}) => ({ argv: [], loadLocalEnvFile: jest.fn(), loadEnv: () => env, log: quietLog(), ...over });

  test('invalid configuration → exit 1, the message from loadEnv, no connection', async () => {
    const createPool = jest.fn();
    const d = deps({
      createPool,
      loadEnv: () => {
        throw new Error('Invalid environment configuration: DB_HOST');
      },
    });
    expect(await revokeAllCommand(d)).toBe(EXIT.ERROR);
    expect(d.loadLocalEnvFile).toHaveBeenCalled();
    expect(createPool).not.toHaveBeenCalled();
    expect(d.log.lines).toEqual(['Invalid environment configuration: DB_HOST']);
  });

  test('a database error → exit 1 with the error code only; the pool is closed', async () => {
    const err = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3306 user=secret'), { code: 'ECONNREFUSED' });
    const pool = fakePool({ fail: err });
    const d = deps({ createPool: () => pool });
    expect(await revokeAllCommand(d)).toBe(EXIT.ERROR);
    expect(pool.ended).toBe(true);
    expect(d.log.lines).toEqual(['Session revocation failed: ECONNREFUSED. Run the dry run to see the current state.']);
  });

  test('an error without a code is labelled by its name, or "error"', async () => {
    for (const [fail, label] of [[new TypeError('x'), 'TypeError'], [{}, 'error']]) {
      const d = deps({ createPool: () => fakePool({ fail }) });
      expect(await revokeAllCommand(d)).toBe(EXIT.ERROR);
      expect(d.log.lines[0]).toBe(`Session revocation failed: ${label}. Run the dry run to see the current state.`);
    }
  });

  test('dry run → exit 0 and the pool is closed; a refusal never creates a pool', async () => {
    const pool = fakePool({ count: '0' });
    expect(await revokeAllCommand(deps({ createPool: () => pool }))).toBe(EXIT.OK);
    expect(pool.ended).toBe(true);
    const createPool = jest.fn();
    expect(await revokeAllCommand(deps({ createPool, argv: [`${CONFIRM_FLAG}=other`] }))).toBe(EXIT.REFUSED);
    expect(createPool).not.toHaveBeenCalled();
  });
});
