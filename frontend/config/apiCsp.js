// Build step: keeps the Content-Security-Policy connect-src in dist/_headers in step with
// VITE_API_URL, so moving the enquiry API (for example from Render to AWS) cannot silently
// block the contact forms in the browser.
//
// - public/_headers stays the source of truth and is never changed; only the copy in the
//   build output is edited, and only by adding the API origin to connect-src.
// - When the origin is already allowed (today: the Render API), the output is byte-identical.
// - When VITE_API_URL is missing or invalid, nothing is added and a warning is printed; the
//   site then shows its "service not available" message (src/lib/enquiryApi.js), as before.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The origin ("https://host[:port]") of an http(s) API base URL, or null if not usable. */
export function apiOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/**
 * Adds `origin` to connect-src of every Content-Security-Policy line in a Netlify _headers
 * text. Returns { text, changed }. Throws if a CSP has no connect-src (the build must not
 * ship a policy this step cannot reason about).
 */
export function addConnectSrc(headersText, origin) {
  let changed = false;
  let sawCsp = false;
  const lines = headersText.split('\n').map((line) => {
    const m = /^([ \t]*Content-Security-Policy:[ \t]*)(.*?)(\r?)$/i.exec(line);
    if (!m) return line;
    sawCsp = true;
    const parts = m[2].split(';');
    const idx = parts.findIndex((p) => p.trim().split(/\s+/)[0].toLowerCase() === 'connect-src');
    if (idx === -1) throw new Error('apiCsp: Content-Security-Policy has no connect-src directive');
    const sources = parts[idx].trim().split(/\s+/).slice(1);
    if (sources.includes(origin)) return line;
    changed = true;
    parts[idx] = `${parts[idx].replace(/\s+$/, '')} ${origin}`;
    return m[1] + parts.join(';') + m[3];
  });
  if (!sawCsp) throw new Error('apiCsp: no Content-Security-Policy found in _headers');
  return { text: lines.join('\n'), changed };
}

/** Vite plugin (build only). */
export function apiCspPlugin({ log = console } = {}) {
  let outDir;
  let apiUrl;
  return {
    name: 'advisor-group:api-csp',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      apiUrl = config.env.VITE_API_URL;
    },
    closeBundle() {
      const file = join(outDir, '_headers');
      if (!existsSync(file)) return;
      const origin = apiOrigin(apiUrl);
      if (!origin) {
        log.warn(
          '[api-csp] VITE_API_URL is missing or invalid: connect-src left unchanged. ' +
            'The contact forms will show "service not available" until it is set.',
        );
        return;
      }
      const { text, changed } = addConnectSrc(readFileSync(file, 'utf8'), origin);
      if (changed) {
        writeFileSync(file, text);
        log.warn(`[api-csp] added ${origin} to connect-src in dist/_headers`);
      }
    },
  };
}
