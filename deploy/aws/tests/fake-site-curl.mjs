#!/usr/bin/env node
// Test double for `curl`, used only by deploy/aws/tests/deploy-frontend.sh. Answers like the
// planned CloudFront distribution in front of a site directory:
//   - the request path goes through deploy/aws/frontend/spa-routing.js (the real function)
//   - files come from FAKE_SITE_DIR; a missing file, _headers or _redirects is a 403 (S3 with OAC)
//   - security headers come from the "/*" block of FAKE_HEADERS_FILE (the response headers policy)
//   - FAKE_CSP overrides the Content-Security-Policy (a policy not yet updated)
//   - FAKE_SPA_BROKEN=1 skips the routing function (a distribution without it)
//   - FAKE_EMPTY=1: nothing published yet (every path 403)
//   - FAKE_HEADERS_PUBLISHED=1: _headers was uploaded by mistake and is served
// Supports the curl options deploy-frontend.sh uses: -sS --proto --tlsv1.2 --max-time -o -D -w.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const ctx = {};
vm.runInNewContext(readFileSync(join(here, '..', 'frontend', 'spa-routing.js'), 'utf8'), ctx);

const args = process.argv.slice(2);
let out = null;
let dumpHeaders = false;
let writeOut = null;
let url = null;
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '-o') out = args[++i];
  else if (a === '-D') dumpHeaders = args[++i] === '-';
  else if (a === '-w') writeOut = args[++i];
  else if (a === '--proto' || a === '--max-time') i += 1;
  else if (a === '-sS' || a === '--tlsv1.2') continue;
  else if (/^https:\/\//.test(a)) url = a;
  else {
    process.stderr.write(`fake curl: unsupported argument ${a}\n`);
    process.exit(2);
  }
}
const { pathname } = new URL(url);
const request = { uri: pathname, querystring: {} };
const uri = process.env.FAKE_SPA_BROKEN === '1' ? pathname : ctx.handler({ request }).uri;
const rel = uri === '/' ? 'index.html' : uri.slice(1);
const file = join(process.env.FAKE_SITE_DIR, rel);
const blocked = (rel === '_headers' && process.env.FAKE_HEADERS_PUBLISHED !== '1') || rel === '_redirects';
const found = process.env.FAKE_EMPTY !== '1' && !blocked && existsSync(file) && statSync(file).isFile();

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.xml': 'application/xml' };
const headers = [];
let status = 403;
let body = '<Error><Code>AccessDenied</Code></Error>';
if (found) {
  status = 200;
  body = readFileSync(file, 'utf8');
  headers.push(['content-type', TYPES[extname(file)] || 'application/octet-stream']);
  const cache = rel === 'index.html' ? 'no-cache' : rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate';
  headers.push(['cache-control', cache]);
} else {
  headers.push(['content-type', 'application/xml']);
}
let block = false;
for (const line of readFileSync(process.env.FAKE_HEADERS_FILE, 'utf8').split('\n')) {
  if (!line.trim() || line.trim().startsWith('#')) continue;
  if (!/^\s/.test(line)) { block = line.trim() === '/*'; continue; }
  if (!block) continue;
  const i = line.indexOf(':');
  const name = line.slice(0, i).trim();
  let value = line.slice(i + 1).trim();
  if (name.toLowerCase() === 'content-security-policy' && process.env.FAKE_CSP !== undefined) value = process.env.FAKE_CSP;
  if (value) headers.push([name, value]);
}

let text = '';
if (dumpHeaders) text += `HTTP/2 ${status}\r\n${headers.map(([n, v]) => `${n}: ${v}\r\n`).join('')}\r\n`;
if (out !== '/dev/null') text += body;
if (writeOut) text += writeOut.replace('%{http_code}', String(status));
process.stdout.write(text);
