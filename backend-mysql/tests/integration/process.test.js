'use strict';

/**
 * Runs the real entry point (node src/server.js) as a child process against the disposable
 * test database and checks the documented start/stop behaviour end to end.
 */
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Starts the server; resolves once it logs "server started". Collects JSON log lines. */
function startServer(extraEnv) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { ...process.env, LOG_LEVEL: 'info', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  let stderr = '';
  let buffered = '';
  const started = new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      buffered += chunk;
      const lines = buffered.split('\n');
      buffered = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const entry = JSON.parse(line);
        logs.push(entry);
        if (entry.msg === 'server started') resolve();
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('exit', (code) => reject(new Error(`server exited early with code ${code}: ${stderr}`)));
  });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { child, logs, started, exited, stderr: () => stderr };
}

/**
 * The signal tests need POSIX signals. On Windows, Node's child.kill('SIGTERM' | 'SIGINT')
 * terminates the child at once (like SIGKILL): its signal handlers never run and the exit code
 * is null, so these tests cannot pass there whatever the server does. Production (Linux,
 * systemd) and CI (ubuntu-latest) deliver real signals, and the tests always run there.
 */
const posixSignals = process.platform === 'win32' ? test.skip : test;

describe('process entry point (node src/server.js)', () => {
  jest.setTimeout(30_000);

  posixSignals.each(['SIGTERM', 'SIGINT'])('starts, answers /health and exits 0 on %s', async (signal) => {
    const port = await freePort();
    const srv = startServer({ PORT: String(port) });
    await srv.started;

    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);

    srv.child.kill(signal);
    const { code } = await srv.exited;
    expect(code).toBe(0);
    const messages = srv.logs.map((l) => l.msg);
    expect(messages).toEqual(expect.arrayContaining(['server started', 'shutting down', 'shutdown complete']));
    expect(srv.logs.find((l) => l.msg === 'shutting down')).toMatchObject({ reason: signal, timeoutMs: 10_000 });
  });

  posixSignals('forces exit 1 after 10 s when an in-flight request blocks the shutdown', async () => {
    const port = await freePort();
    const srv = startServer({ PORT: String(port) });
    await srv.started;

    // A request whose body never finishes keeps its connection active, so server.close()
    // cannot complete on its own.
    const socket = net.connect(port, '127.0.0.1');
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write('POST /api/contact HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{');
    await new Promise((resolve) => setTimeout(resolve, 200));

    const began = Date.now();
    srv.child.kill('SIGTERM');
    const { code } = await srv.exited;
    const took = Date.now() - began;
    socket.destroy();

    expect(code).toBe(1);
    expect(took).toBeGreaterThanOrEqual(9_500);
    expect(took).toBeLessThan(15_000);
    expect(srv.logs.map((l) => l.msg)).toEqual(expect.arrayContaining(['shutting down', 'graceful shutdown timed out; forcing exit']));
    expect(srv.logs.map((l) => l.msg)).not.toContain('shutdown complete');
  });

  test('refuses to start with invalid configuration and prints variable names only', async () => {
    const srv = startServer({ DB_NAME: 'bad-name!', DB_PORT: 'not-a-port' });
    await expect(srv.started).rejects.toThrow(/exited early with code 1/);
    expect(srv.stderr()).toMatch(/Invalid environment configuration: DB_NAME, DB_PORT/);
    expect(srv.stderr()).not.toContain(process.env.DB_PASSWORD);
  });

  test('exits 1 with a safe startup log when the database is unreachable', async () => {
    const port = await freePort();
    const srv = startServer({ PORT: String(port), DB_PORT: '1' });
    await expect(srv.started).rejects.toThrow(/exited early with code 1/);
    const fatal = srv.logs.find((l) => l.msg === 'startup failed');
    expect(fatal.level).toBe(60);
    expect(fatal.err).toEqual(expect.objectContaining({ errorClass: expect.any(String), code: 'ECONNREFUSED' }));
    expect(fatal.err.errorClass).not.toBe('[REDACTED]');
    expect(JSON.stringify(srv.logs)).not.toContain(process.env.DB_PASSWORD);
  });
});
