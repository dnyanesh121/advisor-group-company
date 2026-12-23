'use strict';

/**
 * In-memory stand-in for the mysql2 pool used by unit tests. No database is contacted.
 *
 * Each rule is [matcher, reply]:
 * - matcher: a RegExp or a substring tested against the SQL text;
 * - reply: the value the query resolves to (mysql2 shape: [rows] for SELECT, [{ affectedRows, insertId }]
 *   for writes), a function (params, sql, call) => value, or an Error instance to reject with.
 * The FIRST matching rule wins; a rule with { once: true } is used one time only.
 * An unmatched query fails the test loudly, so a test never passes against SQL it did not expect.
 *
 * pool.getConnection() returns a connection that shares the same rules and call log and records
 * beginTransaction / commit / rollback / release, so transaction behaviour can be asserted.
 */
function fakeDb(rules = []) {
  const list = rules.map((r) => (Array.isArray(r) ? { match: r[0], reply: r[1], ...(r[2] || {}) } : r));
  const calls = [];
  const events = [];

  async function query(sql, params = []) {
    const call = { sql, params };
    calls.push(call);
    const idx = list.findIndex((r) => (r.match instanceof RegExp ? r.match.test(sql) : sql.includes(r.match)));
    if (idx < 0) throw new Error(`fakeDb: unexpected query: ${sql.replace(/\s+/g, ' ').slice(0, 160)}`);
    const rule = list[idx];
    if (rule.once) list.splice(idx, 1);
    const value = typeof rule.reply === 'function' ? await rule.reply(params, sql, call) : rule.reply;
    if (value instanceof Error) throw value;
    return value;
  }

  const conn = {
    query,
    beginTransaction: jest.fn(async () => events.push('begin')),
    commit: jest.fn(async () => events.push('commit')),
    rollback: jest.fn(async () => events.push('rollback')),
    release: jest.fn(() => events.push('release')),
    destroy: jest.fn(() => events.push('destroy')),
  };
  const pool = {
    query,
    getConnection: jest.fn(async () => conn),
    calls,
    events,
    conn,
    /** Rules can be added after creation (e.g. per test). New rules take priority. */
    prepend: (...more) => list.unshift(...more.map((r) => ({ match: r[0], reply: r[1], ...(r[2] || {}) }))),
    /** Calls whose SQL matches. */
    find: (m) => calls.filter((c) => (m instanceof RegExp ? m.test(c.sql) : c.sql.includes(m))),
  };
  return pool;
}

/** mysql2 result helpers. */
const rows = (...r) => [r, []];
const ok = (affectedRows = 1, insertId = 0) => [{ affectedRows, insertId }];

/** Audit rows written through recordAudit, decoded. */
function audits(db) {
  return db.find('INSERT INTO audit_logs').map((c) => ({
    adminId: c.params[0],
    action: c.params[1],
    entityType: c.params[2],
    entityId: c.params[3],
    changes: c.params[4] === null ? null : JSON.parse(c.params[4]),
  }));
}

const silentLogger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

module.exports = { fakeDb, rows, ok, audits, silentLogger };
