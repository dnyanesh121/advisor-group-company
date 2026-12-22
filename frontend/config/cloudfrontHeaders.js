// CloudFront response headers policy for the website on S3 + CloudFront, generated from the
// same public/_headers file Netlify uses, so the two hosts can never drift apart.
//
// - Input: the text of a Netlify _headers file with one block, "/*", plus optionally the
//   "/assets/*" Cache-Control block (see ASSETS_PATH below; ignored here). For the AWS build
//   that is dist/_headers, which already has the API origin in connect-src (config/apiCsp.js).
// - Output: a ResponseHeadersPolicyConfig object for
//   `aws cloudfront create-response-headers-policy` / `update-response-headers-policy`.
// - Every header in _headers must map to the policy. An unknown header, or a value CloudFront
//   cannot express, throws: a new header must never be dropped silently on AWS.
//
// Run `npm run cloudfront:headers -- <dist/_headers>` (scripts/cloudfront-headers-policy.js).

const FRAME_OPTIONS = new Set(['DENY', 'SAMEORIGIN']);
const REFERRER_POLICIES = new Set([
  'no-referrer',
  'no-referrer-when-downgrade',
  'origin',
  'origin-when-cross-origin',
  'same-origin',
  'strict-origin',
  'strict-origin-when-cross-origin',
  'unsafe-url',
]);
// Headers CloudFront only accepts as custom headers (it rejects its security headers there).
const CUSTOM_HEADERS = new Set(['permissions-policy', 'cross-origin-opener-policy']);
// CloudFront quota: the Content-Security-Policy value is at most 1783 characters.
export const CSP_MAX_LENGTH = 1783;

/** Parses a Netlify _headers file into { path: [[Header-Name, value], ...] } (names as written). */
export function parseNetlifyHeaders(text) {
  const rules = {};
  let current = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      current = line.trim();
      if (rules[current]) throw new Error(`cloudfrontHeaders: path ${current} appears twice`);
      rules[current] = [];
      continue;
    }
    const idx = line.indexOf(':');
    if (!current || idx <= 0) throw new Error(`cloudfrontHeaders: header line outside a path block: ${line.trim()}`);
    rules[current].push([line.slice(0, idx).trim(), line.slice(idx + 1).trim()]);
  }
  return rules;
}

function parseHsts(value) {
  const parts = value.split(';').map((p) => p.trim()).filter(Boolean);
  const out = { Override: true, AccessControlMaxAgeSec: NaN, IncludeSubdomains: false, Preload: false };
  for (const part of parts) {
    const m = /^max-age=(\d+)$/i.exec(part);
    if (m) out.AccessControlMaxAgeSec = Number(m[1]);
    else if (/^includeSubDomains$/i.test(part)) out.IncludeSubdomains = true;
    else if (/^preload$/i.test(part)) out.Preload = true;
    else throw new Error(`cloudfrontHeaders: unsupported Strict-Transport-Security part "${part}"`);
  }
  if (!Number.isSafeInteger(out.AccessControlMaxAgeSec)) {
    throw new Error('cloudfrontHeaders: Strict-Transport-Security needs max-age');
  }
  return out;
}

// The one other block allowed: long-lived caching of the content-hashed files in /assets/.
// It is not part of the response headers policy: on AWS, deploy-frontend.sh sets the same
// Cache-Control as S3 object metadata when it uploads assets/.
export const ASSETS_PATH = '/assets/*';
export const ASSETS_CACHE_CONTROL = 'public, max-age=31536000, immutable';

function checkAssetsCacheBlock(rules) {
  const block = rules[ASSETS_PATH];
  if (!block) return;
  const ok = block.length === 1 && block[0][0].toLowerCase() === 'cache-control' && block[0][1] === ASSETS_CACHE_CONTROL;
  if (!ok) {
    throw new Error(`cloudfrontHeaders: ${ASSETS_PATH} may only set "Cache-Control: ${ASSETS_CACHE_CONTROL}"`);
  }
}

/**
 * Builds the ResponseHeadersPolicyConfig. `name` is the policy name in the AWS account.
 * Override is true everywhere: CloudFront replaces whatever the S3 origin sends.
 */
export function responseHeadersPolicy(headersText, { name, comment } = {}) {
  if (!name || !/^[A-Za-z0-9_-]{1,128}$/.test(name)) throw new Error('cloudfrontHeaders: invalid policy name');
  const rules = parseNetlifyHeaders(headersText);
  checkAssetsCacheBlock(rules);
  const paths = Object.keys(rules).filter((p) => p !== ASSETS_PATH);
  if (paths.length !== 1 || paths[0] !== '/*') {
    throw new Error(`cloudfrontHeaders: expected exactly one "/*" block, found: ${paths.join(', ') || 'none'}`);
  }
  const security = {};
  const custom = [];
  const seen = new Set();
  for (const [header, value] of rules['/*']) {
    const key = header.toLowerCase();
    if (seen.has(key)) throw new Error(`cloudfrontHeaders: ${header} set twice`);
    seen.add(key);
    if (!value) throw new Error(`cloudfrontHeaders: ${header} has no value`);
    switch (key) {
      case 'content-security-policy':
        if (value.length > CSP_MAX_LENGTH) {
          throw new Error(`cloudfrontHeaders: CSP is ${value.length} characters; CloudFront allows ${CSP_MAX_LENGTH}`);
        }
        security.ContentSecurityPolicy = { Override: true, ContentSecurityPolicy: value };
        break;
      case 'x-frame-options':
        if (!FRAME_OPTIONS.has(value.toUpperCase())) throw new Error(`cloudfrontHeaders: X-Frame-Options ${value}`);
        security.FrameOptions = { Override: true, FrameOption: value.toUpperCase() };
        break;
      case 'x-content-type-options':
        if (value.toLowerCase() !== 'nosniff') throw new Error(`cloudfrontHeaders: X-Content-Type-Options ${value}`);
        security.ContentTypeOptions = { Override: true };
        break;
      case 'referrer-policy':
        if (!REFERRER_POLICIES.has(value)) throw new Error(`cloudfrontHeaders: Referrer-Policy ${value}`);
        security.ReferrerPolicy = { Override: true, ReferrerPolicy: value };
        break;
      case 'strict-transport-security':
        security.StrictTransportSecurity = parseHsts(value);
        break;
      default:
        if (!CUSTOM_HEADERS.has(key)) {
          throw new Error(`cloudfrontHeaders: no CloudFront mapping for ${header}; add one to config/cloudfrontHeaders.js`);
        }
        custom.push({ Header: header, Value: value, Override: true });
    }
  }
  const config = {
    Name: name,
    Comment: (comment ?? 'Generated from frontend/public/_headers').slice(0, 128),
    SecurityHeadersConfig: security,
  };
  if (custom.length) config.CustomHeadersConfig = { Quantity: custom.length, Items: custom };
  return config;
}

/** The CSP line of a _headers file ("" if none), for comparing with what CloudFront serves. */
export function cspOf(headersText) {
  const rules = parseNetlifyHeaders(headersText);
  const found = (rules['/*'] || []).find(([h]) => h.toLowerCase() === 'content-security-policy');
  return found ? found[1] : '';
}
