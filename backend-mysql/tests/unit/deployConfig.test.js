'use strict';

/**
 * The AWS deployment files (deploy/aws/) must stay consistent with the application:
 * proxy trust, ports, body limits, shutdown timing and production configuration rules.
 */

const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadEnv } = require('../../src/config/env');
const { SECURITY } = require('../../src/config/security');
const { SHUTDOWN_TIMEOUT_MS } = require('../../src/lib/lifecycle');

const DEPLOY = path.resolve(__dirname, '../../../deploy/aws');
const read = (rel) => fs.readFileSync(path.join(DEPLOY, rel), 'utf8');
const REPO = path.resolve(DEPLOY, '../..');

/**
 * File modes Git records for the files under `dir` (relative to the repository root), e.g.
 * '100755' for an executable. Git stores the executable bit on every platform, including Windows,
 * whose file system cannot show it; it is the mode a deployment checks out.
 */
function gitModes(dir) {
  const out = execFileSync('git', ['ls-files', '-s', '--', dir], { cwd: REPO, encoding: 'utf8' });
  return new Map(
    out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [meta, file] = line.split('\t');
        return [file, meta.split(' ')[0]];
      }),
  );
}

/**
 * bash for running deployment scripts in tests. Linux and macOS (CI): `bash` from PATH.
 * Windows: Git for Windows' own bash.exe, found from git's install folder; `bash` from PATH is
 * not used there because it may be WSL's, which cannot open Windows paths. null when none exists.
 */
function findBash() {
  if (process.platform !== 'win32') return 'bash';
  try {
    // e.g. C:/Program Files/Git/mingw64/libexec/git-core -> C:/Program Files/Git
    const root = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', '..');
    return [path.join(root, 'bin', 'bash.exe'), path.join(root, 'usr', 'bin', 'bash.exe')].find((p) => fs.existsSync(p)) || null;
  } catch {
    return null;
  }
}
const BASH = findBash();
const NO_BASH = 'SKIPPED: bash not found (Windows: install Git for Windows, whose bin\\bash.exe is used; WSL bash is not)';

/** systemd EnvironmentFile format: NAME=value lines; comments only on their own lines. */
function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!m) throw new Error(`not NAME=value: ${line}`);
    out[m[1]] = m[2];
  }
  return out;
}

const kb = (v) => {
  const m = /^(\d+)(k|kb)$/i.exec(v);
  return Number(m[1]);
};

describe('deploy/aws configuration', () => {
  const config = parseEnvFile(read('env/config.env.example'));
  const secrets = parseEnvFile(read('env/secrets.env.example'));
  const nginx = read('nginx/fa-api.conf');
  const unit = read('systemd/fa-api.service');

  test('config.env: systemd-safe syntax (no quotes, spaces or inline comments in values)', () => {
    for (const [k, v] of Object.entries(config)) {
      expect([k, /["'\s#$]/.test(v)]).toEqual([k, false]);
    }
  });

  test('config.env + secrets.env satisfy the production schema', () => {
    const filled = Object.fromEntries(Object.entries({ ...config, ...secrets }).map(([k, v]) => [k, v.replace(/[<>]/g, '')]));
    const env = loadEnv(filled);
    expect(env).toMatchObject({ NODE_ENV: 'production', DB_SSL: true, TRUST_PROXY: 1, PROXY_DIAGNOSTICS: false, HOST: '127.0.0.1' });
    expect(env.SESSION_COOKIE_NAME.startsWith('__Host-')).toBe(true);
    expect(env.CORS_PUBLIC_ORIGINS.every((o) => o.startsWith('https://'))).toBe(true);
    expect(env.CORS_ADMIN_ORIGINS).toEqual([]);
  });

  test('config.env + secrets.env with unfilled placeholders are refused (the API cannot start)', () => {
    expect(() => loadEnv({ ...config, ...secrets })).toThrow(/CORS_PUBLIC_ORIGINS/);
    expect(() => loadEnv({ ...config, ...secrets })).toThrow(/DB_HOST/);
    expect(config.CORS_PUBLIC_ORIGINS).not.toMatch(/netlify\.app/);
  });

  test('secrets stay out of config.env; secrets.env holds only the runtime account', () => {
    for (const k of ['DB_USER', 'DB_PASSWORD', 'DB_MIGRATION_USER', 'DB_MIGRATION_PASSWORD', 'FAST2SMS_API_KEY']) {
      expect(config).not.toHaveProperty(k);
    }
    expect(Object.keys(secrets).sort()).toEqual(['DB_PASSWORD', 'DB_USER']);
    for (const v of Object.values(secrets)) expect(v).toMatch(/^<[a-z-]+>$/); // placeholders only
    expect(config).not.toHaveProperty('HOST'); // unset → 127.0.0.1 in production
  });

  test('nginx: one hop that REPLACES X-Forwarded-For, matching TRUST_PROXY=1', () => {
    expect(config.TRUST_PROXY).toBe('1');
    expect(nginx).toMatch(/proxy_set_header\s+X-Forwarded-For\s+\$remote_addr;/);
    expect(nginx).not.toMatch(/\$proxy_add_x_forwarded_for/);
  });

  test('nginx: access log has no query strings or referer (search terms can hold customer PII)', () => {
    const conf = read('nginx/fa-api.conf');
    const format = conf.match(/log_format fa_api_noquery ([^;]+);/);
    expect(format).not.toBeNull();
    expect(format[1]).not.toMatch(/\$(request|request_uri|args|query_string|arg_\w+|http_referer)\b/);
    expect(format[1]).toMatch(/"\$request_method \$uri \$server_protocol" \$status /);
    const accessLogs = conf.match(/^\s*access_log .*$/gm);
    expect(accessLogs).toHaveLength(2);
    for (const line of accessLogs) expect(line).toMatch(/ fa_api_noquery;$/);
  });

  test('nginx: proxies to the loopback port the API listens on', () => {
    expect(nginx).toMatch(new RegExp(`proxy_pass\\s+http://127\\.0\\.0\\.1:${config.PORT};`));
  });

  test('nginx: body limit above the app limits, so the app answers 413 itself', () => {
    const limit = kb(/client_max_body_size\s+(\S+);/.exec(nginx)[1]);
    expect(limit).toBeGreaterThan(kb(SECURITY.bodyLimits.admin));
    expect(limit).toBeGreaterThan(kb(SECURITY.bodyLimits.public));
  });

  test('nginx: TLS 1.2+ only, HTTP redirects to HTTPS, no duplicate security headers', () => {
    expect(nginx).toMatch(/ssl_protocols\s+TLSv1\.2 TLSv1\.3;/);
    expect(nginx).toMatch(/return 301 https:\/\/\$host\$request_uri;/);
    expect(nginx).not.toMatch(/add_header\s+(Strict-Transport-Security|Content-Security-Policy|X-Frame-Options)/i);
  });

  test('systemd: node started directly, graceful stop longer than the app shutdown limit', () => {
    expect(unit).toMatch(/^ExecStart=\/usr\/bin\/node src\/server\.js$/m);
    expect(unit).not.toMatch(/ExecStart=.*npm/);
    expect(unit).toMatch(/^KillSignal=SIGTERM$/m);
    const stop = Number(/^TimeoutStopSec=(\d+)$/m.exec(unit)[1]);
    expect(stop * 1000).toBeGreaterThan(SHUTDOWN_TIMEOUT_MS);
    expect(unit).not.toMatch(/^MemoryDenyWriteExecute=/m); // V8 JIT
  });

  test('systemd: unprivileged user, both environment files, working directory is the active release', () => {
    expect(unit).toMatch(/^User=fa-api$/m);
    expect(unit).toMatch(/^EnvironmentFile=\/etc\/fa-api\/config\.env$/m);
    expect(unit).toMatch(/^EnvironmentFile=\/etc\/fa-api\/secrets\.env$/m);
    expect(unit).toMatch(/^WorkingDirectory=\/opt\/fa-api\/current$/m);
    expect(unit).toMatch(/^NoNewPrivileges=true$/m);
  });

  test('scripts are executable and strict-mode bash', () => {
    const dir = path.join(DEPLOY, 'scripts');
    const modes = gitModes('deploy/aws/scripts');
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      // The mode Git records is the one a deployment checks out: checked on every platform.
      expect([f, modes.get(`deploy/aws/scripts/${f}`)]).toEqual([f, '100755']);
      // The checked-out file is executable too (Windows file systems have no executable bit).
      if (process.platform !== 'win32') expect([f, (fs.statSync(full).mode & 0o111) !== 0]).toEqual([f, true]);
      expect([f, /^#!\/usr\/bin\/env bash\n/.test(fs.readFileSync(full, 'utf8'))]).toEqual([f, true]);
      expect([f, fs.readFileSync(full, 'utf8').includes('set -euo pipefail')]).toEqual([f, true]);
    }
  });
  test('verify-production script: read-only (GET and preflight only) and checks the exact API CSP', () => {
    const src = read('scripts/verify-production.sh');
    const methods = [...src.matchAll(/(?:-X|--request)\s+([A-Z]+)/g)].map((m) => m[1]);
    expect(methods.length).toBeGreaterThan(0);
    expect(methods.every((m) => m === 'OPTIONS')).toBe(true);
    expect(src).not.toMatch(/\s(-d|--data[\w-]*|-F|--form[\w-]*|-T|--upload-file|-u|--user)\s/);
    expect(src).not.toMatch(/auth\/login/);
    expect(src).not.toMatch(/--location|\s-L\s/); // never follows a redirect into another request
    expect(src).toContain("expected_csp=\"default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'\"");
  });

  // Runs the script, so it needs bash. Without one (Windows without Git for Windows) it is skipped,
  // and its name says why; CI on Linux always has bash and always runs it.
  (BASH ? test : test.skip)(
    `verify-production script: the CORS origin is explicit or comes from --frontend, never a bad value${BASH ? '' : ` [${NO_BASH}]`}`,
    () => {
      // Git for Windows' bash reads C:/... paths; forward slashes avoid backslash escapes.
      const script = path.join(DEPLOY, 'scripts', 'verify-production.sh').split(path.sep).join('/');
      const run = (...args) => spawnSync(BASH, [script, ...args], { encoding: 'utf8', timeout: 10000 });
      for (const bad of [['--origin', 'http://www.example.com'], ['--origin', 'https://www.example.com/path'], ['--frontend', 'ftp://x']]) {
        const r = run('--api', 'https://api.example.invalid', ...bad);
        expect([bad.join(' '), r.error]).toEqual([bad.join(' '), undefined]); // bash itself started
        expect([bad.join(' '), r.status]).toEqual([bad.join(' '), 2]);
      }
    },
  );

  test('verify-production script: no silent Netlify default for the CORS origin', () => {
    const src = read('scripts/verify-production.sh');
    expect(src).toMatch(/^api="" origin="" frontend=""/m); // no silent Netlify default
    expect(src).toContain('WARN  no --origin or --frontend');
  });

  // Regressions found by an end-to-end run of the scripts in a systemd container.
  test('deploy/rollback scripts: no self-referencing "current" on a first deploy', () => {
    for (const f of ['deploy-release.sh', 'rollback-release.sh']) {
      const src = read(`scripts/${f}`);
      expect([f, /readlink -f "\$\{BASE\}\/current"/.test(src)]).toEqual([f, false]);
      expect([f, /readlink -e "\$\{BASE\}\/current"/.test(src)]).toEqual([f, true]);
    }
  });

  test('deploy/rollback scripts: clear the unit start limit before restarting', () => {
    for (const f of ['deploy-release.sh', 'rollback-release.sh']) {
      const src = read(`scripts/${f}`);
      expect([f, src.indexOf('systemctl reset-failed fa-api') !== -1]).toEqual([f, true]);
      expect([f, src.indexOf('systemctl reset-failed fa-api') < src.lastIndexOf('systemctl restart fa-api')]).toEqual([f, true]);
    }
  });

  test('deploy script: a release stopped at the migration check can be resumed, and is restored on rollback', () => {
    const src = read('scripts/deploy-release.sh');
    expect(src).toMatch(/\.fa-release-installed/);
    expect(src).not.toMatch(/already installed; to switch to it use rollback/);
    expect(src).toMatch(/old_previous/);
    expect(src).toMatch(/grep -q '"check:config"'/);
  });
  test('sql/app-grants.sql: every table of the schema is granted, no DDL, lockout can read login_attempts', () => {
    const sql = read('sql/app-grants.sql');
    const migrations = path.join(__dirname, '..', '..', 'src', 'db', 'migrations');
    const tables = new Set();
    for (const f of fs.readdirSync(migrations)) {
      for (const m of fs.readFileSync(path.join(migrations, f), 'utf8').matchAll(/CREATE TABLE `?([a-z_]+)/g)) tables.add(m[1]);
    }
    const grants = {};
    for (const m of sql.matchAll(/^GRANT ([A-Z, ]+?)\s+ON advisor_group_company\.([a-z_]+)\s/gm)) {
      grants[m[2]] = m[1].split(',').map((x) => x.trim());
    }
    expect(Object.keys(grants).sort()).toEqual([...tables].sort());
    for (const privs of Object.values(grants)) {
      expect(privs.every((x) => ['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(x))).toBe(true);
    }
    expect(grants.login_attempts).toEqual(expect.arrayContaining(['SELECT', 'INSERT']));
    expect(grants.enquiries).not.toContain('DELETE');
    expect(grants.audit_logs).toEqual(['SELECT', 'INSERT']);
    expect(sql).not.toMatch(/ON advisor_group_company\.\*/);
  });

  test('database: Amazon RDS for MySQL on 3306 over verified TLS, with the CA bundle setup-server.sh installs', () => {
    expect(config).toMatchObject({ DB_PORT: '3306', DB_SSL: 'true', DB_HOST: '<rds-endpoint-hostname>' });
    const setup = read('scripts/setup-server.sh');
    expect(setup).toContain(`install -o root -g root -m 0644 "$here/rds/global-bundle.pem" ${config.DB_SSL_CA}`);
    expect(setup).toMatch(/sha256sum -c --quiet global-bundle\.pem\.sha256\) \|\| die/);
    // The app opens DB_SSL_CA as user fa-api; /etc/fa-api is 0750 root, so the bundle must live elsewhere.
    expect(setup).toMatch(/install -d -o root -g root -m 0750 \/etc\/fa-api$/m);
    expect(config.DB_SSL_CA.startsWith('/etc/fa-api/')).toBe(false);
    expect(setup).toContain(`install -d -o root -g root -m 0755 ${path.posix.dirname(config.DB_SSL_CA)}`);
    expect(setup).not.toMatch(/tidb/i);
  });

  test('RDS CA bundle: checksum matches and every certificate is a valid, self-signed Amazon RDS root CA', () => {
    const pem = read('rds/global-bundle.pem');
    const [sum, name] = read('rds/global-bundle.pem.sha256').trim().split(/\s+/);
    expect(name).toBe('global-bundle.pem');
    expect(crypto.createHash('sha256').update(fs.readFileSync(path.join(DEPLOY, 'rds/global-bundle.pem'))).digest('hex')).toBe(sum);
    const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
    expect(pem.replace(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g, '').trim()).toBe('');
    expect(blocks.length).toBeGreaterThan(0);
    const inAYear = Date.now() + 365 * 24 * 3600 * 1000;
    for (const block of blocks) {
      const cert = new crypto.X509Certificate(block);
      expect([cert.subject, cert.ca, cert.subject === cert.issuer, cert.verify(cert.publicKey)]).toEqual([cert.subject, true, true, true]);
      expect(cert.subject).toMatch(/^OU=Amazon RDS$/m);
      expect(cert.subject).toMatch(/^O=Amazon Web Services\\, Inc\.$/m); // Node escapes the comma
      expect([cert.subject, new Date(cert.validTo).getTime() > inAYear]).toEqual([cert.subject, true]);
    }
  });

  test('sql/db-users.sql: two TLS-only accounts; the migration account gets DDL, the runtime account nothing yet', () => {
    const sql = read('sql/db-users.sql');
    expect(sql).toMatch(/CREATE DATABASE IF NOT EXISTS advisor_group_company\s+CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;/);
    const users = [...sql.matchAll(/^CREATE USER IF NOT EXISTS '(<[a-z-]+>)'@'%' IDENTIFIED BY '(<[a-z-]+>)' REQUIRE SSL;$/gm)];
    expect(users.map((m) => m[1])).toEqual(['<app-user>', '<migration-user>']);
    const grants = [...sql.matchAll(/^GRANT ([\s\S]+?)\s+ON (\S+) TO '(<[a-z-]+>)'@'%';$/gm)];
    expect(grants.map((m) => [m[2], m[3]])).toEqual([['advisor_group_company.*', '<migration-user>']]);
    expect(grants[0][1].split(',').map((x) => x.trim())).toEqual([
      'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'ALTER', 'DROP', 'INDEX', 'REFERENCES',
    ]);
    expect(sql).not.toMatch(/GRANT ALL|WITH GRANT OPTION|SUPER|\*\.\*/);
  });

  test('run-migrations.sh: fresh database needs an explicit "initialise", every apply an RDS snapshot', () => {
    const src = read('scripts/run-migrations.sh');
    expect(src).toMatch(/grep -q '\^No Completed Migration files Found' <<<"\$status" && fresh=1/);
    expect(src).toMatch(/\[\[ "\$init" == initialise \]\] \|\| die/);
    expect(src).toMatch(/manual RDS snapshot/);
    expect(src).not.toMatch(/tidb/i);
    // Migration secret values follow the same character rules as render-secrets.sh.
    const rule = /select\(\.value \| type == "string" and length > 0 and \(test\("\[\\\\s\\"'"'"'\$\\\\\\\\#\]"\) \| not\)\)/;
    expect(src).toMatch(rule);
    expect(read('scripts/render-secrets.sh')).toMatch(rule);
  });

  test('cloudwatch: the agent user reads every shipped log through group adm (config, log files and script agree)', () => {
    const cw = JSON.parse(read('cloudwatch/amazon-cloudwatch-agent.json'));
    const user = cw.agent.run_as_user;
    expect(user).toBe('cwagent');
    const files = cw.logs.logs_collected.files.collect_list.map((f) => f.file_path).sort();
    expect(files).toEqual(['/var/log/fa-api/app.log', '/var/log/nginx/fa-api.access.log', '/var/log/nginx/fa-api.error.log']);
    // Every shipped file is readable by group adm, and by nobody else outside its owner.
    expect(read('scripts/setup-server.sh')).toMatch(/install -d -o syslog -g adm -m 0750 \/var\/log\/fa-api\n/);
    expect(read('logrotate/30-fa-api-rsyslog.conf')).toMatch(/fileOwner="syslog" fileGroup="adm" fileCreateMode="0640"/);
    expect(read('logrotate/fa-api')).toMatch(/^\s*create 0640 syslog adm$/m);
    expect(nginx).toMatch(/access_log \/var\/log\/nginx\/fa-api\.access\.log /);
    expect(nginx).toMatch(/error_log\s+\/var\/log\/nginx\/fa-api\.error\.log /);

    const script = read('scripts/setup-cloudwatch-agent.sh');
    // User and file list come from the agent config, so the two cannot drift apart.
    expect(script).toContain(`jq -r '.agent.run_as_user // empty'`);
    expect(script).toContain(`jq -r '.logs.logs_collected.files.collect_list[].file_path'`);
    // adm before the restart: a running process keeps the groups it started with.
    const configure = script.slice(script.indexOf('configure_agent() {'), script.indexOf('check() {'));
    expect(configure.indexOf('usermod -aG adm "$agent_user"')).toBeGreaterThan(-1);
    expect(configure.indexOf('systemctl restart "$SERVICE"')).toBeGreaterThan(configure.indexOf('usermod -aG adm'));
    // The package is installed only after its signature matched the pinned AWS key.
    expect(script).toContain('KEY_FPR=937616F3450B7D806CBD9725D58167303B789C72'); // gitleaks:allow (public key fingerprint)
    expect(script.indexOf('dpkg -i')).toBeGreaterThan(script.indexOf('VALIDSIG'));
    // The check covers membership, the running process and every file.
    expect(script).toMatch(/\/proc\/\$pid\/status/);
    expect(script).toMatch(/runuser -u "\$agent_user" -- head -c 1 "\$f"/);
  });

  test('release transfer: runbook, backend-release workflow and deploy-release.sh use the same files', () => {
    const repo = path.resolve(DEPLOY, '../..');
    const workflow = fs.readFileSync(path.join(repo, '.github/workflows/backend-release.yml'), 'utf8');
    const doc = fs.readFileSync(path.join(repo, 'backend-mysql/docs/RELEASE_TRANSFER.md'), 'utf8');
    expect(workflow).toContain('name: fa-api-${{ steps.commit.outputs.sha }}');
    expect(workflow).toContain('sha256sum "fa-api-${SHA}.tar.gz" > "fa-api-${SHA}.tar.gz.sha256"');
    expect(workflow).toContain('cat "fa-api-${SHA}.tar.gz.sha256"'); // the line the runbook compares against
    expect(workflow).toMatch(/retention-days: 30\n/);
    expect(read('scripts/deploy-release.sh')).toContain('sha256sum --check --status "$(basename "$tarball").sha256"');

    expect(doc).toContain('gh run download "$RUN_ID" --repo "$REPO" -n "fa-api-$SHA" -D "release-$SHA"');
    expect(doc).toContain('unzip -o "fa-api-$SHA.zip" -d "release-$SHA"');
    expect(doc).toMatch(/aws s3 presign "s3:\/\/\$BUCKET\/releases\/\$SHA\/fa-api-\$SHA\.tar\.gz" +--expires-in 900/);
    expect(doc).toContain('curl -fsS --proto \'=https\' -o "fa-api-$SHA.tar.gz" "$url"');
    expect((doc.match(/sha256sum -c /g) || []).length).toBeGreaterThanOrEqual(4);
    expect(doc).toContain('sudo ~/fa/deploy/aws/scripts/deploy-release.sh "$SHA" ~/release-$SHA/fa-api-$SHA.tar.gz');
    expect(doc).toContain('aws s3 rm "s3://$BUCKET/releases/$SHA/" --recursive');
    expect(doc).toMatch(/retention-days: 30/);
  });

  test('release transfer: S3 bucket is TLS-only and short-lived; the operator policy is limited to releases/', () => {
    const bucket = JSON.parse(read('s3/releases-bucket-policy.json'));
    expect(bucket.Statement).toEqual([
      expect.objectContaining({ Effect: 'Deny', Principal: '*', Action: 's3:*', Condition: { Bool: { 'aws:SecureTransport': 'false' } } }),
    ]);
    const lifecycle = JSON.parse(read('s3/releases-lifecycle.json'));
    expect(lifecycle.Rules).toEqual([
      expect.objectContaining({ Status: 'Enabled', Filter: { Prefix: 'releases/' }, Expiration: { Days: 7 } }),
    ]);
    const operator = JSON.parse(read('s3/release-operator-policy.json'));
    for (const st of operator.Statement) {
      expect(st.Effect).toBe('Allow');
      expect([].concat(st.Action).every((a) => ['s3:PutObject', 's3:GetObject', 's3:DeleteObject', 's3:ListBucket'].includes(a))).toBe(true);
      expect(st.Resource).toMatch(/^arn:aws:s3:::<bucket>(\/releases\/\*)?$/);
    }
    const list = operator.Statement.find((st) => st.Action === 's3:ListBucket');
    expect(list.Condition).toEqual({ StringLike: { 's3:prefix': ['releases/*'] } });
  });
});
