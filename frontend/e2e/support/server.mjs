// Local static server for the browser (E2E) tests. Serves the E2E build (dist-e2e/) the way
// Netlify serves the site:
//   - every response gets the headers of dist-e2e/_headers (the production file, with the test
//     API origin added to connect-src by the normal build step, config/apiCsp.js);
//   - missing paths follow dist-e2e/_redirects (SPA fallback to /index.html with 200, and a
//     404 page for missing /assets/ files).
// It refuses to start if the build could reach a real enquiry API: the bundle must call only
// https://api.e2e.test, which the tests answer themselves (e2e/support/mockApi.js).
//
// A second build, dist-e2e-noapi/ (E2E_BUILD=noapi), is made with no VITE_API_URL at all, for
// the test of the forms' "service not available" state (no-api-build.spec.js). For it the
// check is the reverse: neither the CSP nor the bundle may name any API, test or real.
//
// Started by playwright.config.js. By hand: npx vite build --outDir dist-e2e --emptyOutDir
// (with VITE_API_URL=https://api.e2e.test), then node e2e/support/server.mjs.
import { createServer } from 'node:http';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const E2E_API_ORIGIN = 'https://api.e2e.test';
export const BUILDS = Object.freeze({
  mock: fileURLToPath(new URL('../../dist-e2e/', import.meta.url)), // API = the mocked test API
  noapi: fileURLToPath(new URL('../../dist-e2e-noapi/', import.meta.url)), // no API configured
});
export const ROOT = BUILDS.mock;
export const DEFAULT_PORT = 4317; // the no-API build is served on DEFAULT_PORT + 1

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

// Netlify configuration files are never served as files.
const HIDDEN = new Set(['/_headers', '/_redirects']);

/** Netlify path pattern: exact path, or a trailing "*" matching any rest of the path. */
function matches(pattern, path) {
  return pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern;
}

/** Parses a Netlify _headers file into [{ pattern, headers: [[name, value]] }]. */
export function parseHeaders(text) {
  const blocks = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      blocks.push({ pattern: line.trim(), headers: [] });
      continue;
    }
    const at = line.indexOf(':');
    if (at === -1 || blocks.length === 0) throw new Error(`_headers: cannot read line: ${line.trim()}`);
    blocks.at(-1).headers.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
  }
  return blocks;
}

/** Headers for a path: every matching block applies; repeated names are joined with ", ". */
export function headersFor(blocks, path) {
  const out = {};
  for (const block of blocks) {
    if (!matches(block.pattern, path)) continue;
    for (const [name, value] of block.headers) {
      const key = name.toLowerCase();
      out[key] = out[key] ? `${out[key]}, ${value}` : value;
    }
  }
  return out;
}

/** Parses a Netlify _redirects file into [{ from, to, status }] (rewrites only, in order). */
export function parseRedirects(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [from, to, status = '301'] = l.split(/\s+/);
      return { from, to, status: Number.parseInt(status, 10) };
    });
}

/**
 * Stops with an error unless the build only ever talks to the test API (api 'mock'), or, for
 * the no-API build (api 'none'), names no API at all.
 */
export function checkBuild(root = ROOT, { api = 'mock' } = {}) {
  const fail = (why) => {
    throw new Error(`e2e server: refusing to serve ${root}: ${why}`);
  };
  if (!existsSync(join(root, 'index.html'))) fail('index.html is missing (build first)');
  const csp = headersFor(parseHeaders(readFileSync(join(root, '_headers'), 'utf8')), '/')['content-security-policy'] || '';
  const assets = join(root, 'assets');
  const js = readdirSync(assets).filter((f) => f.endsWith('.js'));
  const bundle = js.map((f) => readFileSync(join(assets, f), 'utf8')).join('\n');
  if (/onrender\.com|netlify\.app|amazonaws\.com/.test(bundle)) fail('the bundle names a real hosting or API host');
  if (api === 'mock') {
    if (!/connect-src [^;]*https:\/\/api\.e2e\.test[ ;]/.test(`${csp};`)) fail('connect-src does not include the test API');
    if (!bundle.includes(`${E2E_API_ORIGIN}`)) fail(`the bundle does not call ${E2E_API_ORIGIN} (VITE_API_URL not set for the build?)`);
  } else if (api === 'none') {
    const publicCsp = headersFor(parseHeaders(readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8')), '/')['content-security-policy'];
    if (csp !== publicCsp) fail('the CSP differs from public/_headers (an API origin was added?)');
    if (bundle.includes('api.e2e.test')) fail('the no-API bundle names the test API');
    if (/VITE_API_URL is missing or invalid/.test(bundle) === false) fail('the bundle lacks the missing-API handling');
  } else {
    fail(`unknown api mode ${api}`);
  }
}

export function startServer({ root = ROOT, api = 'mock', port = DEFAULT_PORT, host = '127.0.0.1' } = {}) {
  checkBuild(root, { api });
  const blocks = parseHeaders(readFileSync(join(root, '_headers'), 'utf8'));
  const redirects = parseRedirects(readFileSync(join(root, '_redirects'), 'utf8'));
  const base = resolve(root) + sep;

  const fileFor = (path) => {
    if (HIDDEN.has(path)) return null;
    const file = resolve(root, `.${path}`);
    if (!file.startsWith(base)) return null; // outside dist-e2e
    try {
      return statSync(file).isFile() ? file : null;
    } catch {
      return null;
    }
  };

  const server = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    let path;
    try {
      path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    let status = 200;
    let file = fileFor(path === '/' ? '/index.html' : path);
    if (!file) {
      const rule = redirects.find((r) => matches(r.from, path));
      file = rule && fileFor(rule.to);
      status = rule ? rule.status : 404;
    }
    const headers = { ...headersFor(blocks, path) };
    if (!file) {
      res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    headers['content-type'] = TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
    const body = readFileSync(file);
    headers['content-length'] = String(body.length);
    res.writeHead(status, headers).end(req.method === 'HEAD' ? undefined : body);
  });

  return new Promise((done, failed) => {
    server.once('error', failed);
    server.listen(port, host, () => done(server));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const build = process.env.E2E_BUILD || 'mock';
  if (!Object.hasOwn(BUILDS, build)) {
    console.error(`e2e server: E2E_BUILD must be one of ${Object.keys(BUILDS).join(', ')}`);
    process.exit(1);
  }
  const port = Number.parseInt(process.env.E2E_PORT || `${DEFAULT_PORT}`, 10);
  startServer({ root: BUILDS[build], api: build === 'mock' ? 'mock' : 'none', port })
    .then(() => console.log(`e2e server: http://127.0.0.1:${port} (${build} build, production _headers and _redirects)`))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
