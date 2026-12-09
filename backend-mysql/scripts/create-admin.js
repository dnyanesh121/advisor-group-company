'use strict';

/**
 * Creates the FIRST super_admin interactively (design §3.6, §4.7).
 * Run in the hosting shell: `npm run admin:create`.
 * The password is typed at a hidden prompt: never in code, seeds, git, arguments or logs.
 * Refuses to run if a super_admin already exists (others are created via POST /users).
 */
const readline = require('node:readline');
const { loadEnv, loadLocalEnvFile } = require('../src/config/env');
const { createPool } = require('../src/config/database');
const { createUser } = require('../src/modules/admin-users/service');

function ask(rl, question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    if (!hidden) return rl.question(question, (a) => resolve(a.trim()));
    const output = rl.output;
    rl.output = { write: () => {} };
    output.write(question);
    rl.question('', (a) => {
      rl.output = output;
      output.write('\n');
      resolve(a);
    });
  });
}

async function main() {
  loadLocalEnvFile();
  const env = loadEnv();
  const pool = createPool(env);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    const [[{ n }]] = await pool.query(
      "SELECT COUNT(*) AS n FROM admin_users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'super_admin'",
    );
    if (Number(n) > 0) {
      console.error('A super_admin already exists. Create further users through the admin API.');
      process.exitCode = 1;
      return;
    }
    const email = (await ask(rl, 'Email: ')).toLowerCase();
    const name = await ask(rl, 'Full name: ');
    const pw = await ask(rl, 'Password (12-128 chars, hidden): ', { hidden: true });
    const confirm = await ask(rl, 'Confirm password: ', { hidden: true });
    if (pw !== confirm) {
      console.error('Passwords do not match.');
      process.exitCode = 1;
      return;
    }
    const user = await createUser(pool, {
      ctx: { adminId: null, ip: null, requestId: null },
      email,
      name,
      role: 'super_admin',
      password: pw,
      mustChangePassword: false,
    });
    console.log(`super_admin created (id ${user.id}).`);
  } catch (err) {
    console.error(err.errors ? err.errors.map((e) => e.message).join('; ') : err.message);
    process.exitCode = 1;
  } finally {
    rl.close();
    await pool.end();
  }
}

main();
