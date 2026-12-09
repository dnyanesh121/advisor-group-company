'use strict';

/**
 * TEMPORARY proxy-chain diagnostic for finding the correct TRUST_PROXY value (finding P2-02).
 *
 * Off unless PROXY_DIAGNOSTICS=true. When on, it logs ONE line per POST to the admin login
 * path describing the SHAPE of the proxy chain, never its contents:
 *   - how many X-Forwarded-For entries arrived, and the class of each one
 *     (private, public, documentation range, ...), never the address itself;
 *   - the class of the direct connection (socket) address;
 *   - which position Express picked as req.ip under the current TRUST_PROXY;
 *   - whether other client-IP headers are present (yes/no only, never their values);
 *   - the platform request id (Render Rndr-Id / AWS X-Amzn-Trace-Id), so a line can be
 *     matched with the platform's own request log.
 * At most MAX_EVENTS lines per process. It never changes the request or the response.
 *
 * To remove: delete this file and its test, the PROXY_DIAGNOSTICS line in config/env.js and
 * .env.example, and the two lines that mount it in app.js.
 */

const net = require('node:net');

const LOGIN_PATH = '/api/v1/admin/auth/login';
const MAX_EVENTS = 200;
// Only the classes of the last (right-most, platform-side) entries are logged, so an oversized
// client header cannot produce an oversized log line. xffCount stays exact.
const MAX_XFF_CLASSES = 20;

function blockList(ranges) {
  const list = new net.BlockList();
  for (const [addr, prefix, family] of ranges) list.addSubnet(addr, prefix, family);
  return list;
}

// Checked in this order; the first match wins.
const CLASSES = [
  ['loopback', blockList([['127.0.0.0', 8, 'ipv4'], ['::1', 128, 'ipv6']])],
  ['linklocal', blockList([['169.254.0.0', 16, 'ipv4'], ['fe80::', 10, 'ipv6']])],
  ['private', blockList([['10.0.0.0', 8, 'ipv4'], ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'], ['fc00::', 7, 'ipv6']])],
  ['cgnat', blockList([['100.64.0.0', 10, 'ipv4']])],
  // RFC 5737 / RFC 3849 documentation ranges: only ever seen when a client forges them,
  // so a "doc" entry marks a value that came from the request, not from the platform.
  ['doc', blockList([['192.0.2.0', 24, 'ipv4'], ['198.51.100.0', 24, 'ipv4'], ['203.0.113.0', 24, 'ipv4'], ['2001:db8::', 32, 'ipv6']])],
];

/** Strips brackets, an IPv4 port and the IPv4-mapped IPv6 prefix. Returns null if not an IP. */
function normalize(value) {
  let v = String(value || '').trim();
  if (v.startsWith('[') && v.includes(']')) v = v.slice(1, v.indexOf(']'));
  const v4port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(v);
  if (v4port) v = v4port[1];
  if (/^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/i.test(v)) v = v.slice(7);
  return net.isIP(v) ? v : null;
}

/** Class of one address: loopback | linklocal | private | cgnat | doc | public | invalid | empty. */
function classify(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 'empty';
  const ip = normalize(value);
  if (!ip) return 'invalid';
  const family = net.isIPv4(ip) ? 'ipv4' : 'ipv6';
  for (const [name, list] of CLASSES) {
    if (list.check(ip, family)) return name;
  }
  return 'public';
}

function xffEntries(req) {
  const raw = req.headers['x-forwarded-for'];
  if (raw === undefined) return [];
  return String(raw).split(',').map((s) => s.trim());
}

/**
 * Where req.ip came from: "socket", "xff-<k>" (k-th entry counted from the RIGHT, 1-based,
 * which is the TRUST_PROXY value that selects it) or "unknown". Values are compared in memory
 * only; only the position is logged.
 */
function reqIpSource(req, entries) {
  const ip = normalize(req.ip);
  if (ip && ip === normalize(req.socket && req.socket.remoteAddress)) return 'socket';
  for (let k = 1; k <= entries.length; k += 1) {
    if (ip && ip === normalize(entries[entries.length - k])) return `xff-${k}`;
  }
  return 'unknown';
}

// Presence only. cloudfront-viewer-address is AWS CloudFront's client-IP header (planned AWS option C).
const OTHER_HEADERS = ['forwarded', 'x-real-ip', 'true-client-ip', 'cf-connecting-ip', 'cloudfront-viewer-address', 'x-envoy-external-address', 'via'];

/** Opaque platform request ids, kept only if they look like ids (never free text). */
function requestIds(req) {
  const rndr = req.get('rndr-id');
  const amzn = req.get('x-amzn-trace-id');
  return {
    rndrId: rndr && /^[A-Za-z0-9-]{1,64}$/.test(rndr) ? rndr : undefined,
    // AWS trace ids never contain dots, so a dotted (IP-like) value is dropped.
    amznTraceId: amzn && /^[A-Za-z0-9=;-]{1,256}$/.test(amzn) ? amzn : undefined,
  };
}

/** The log fields for one request. Contains no address and no header value except the ids. */
function describe(req) {
  const entries = xffEntries(req);
  const present = {};
  for (const h of OTHER_HEADERS) present[h] = req.headers[h] !== undefined;
  return {
    trustProxy: req.app.get('trust proxy'),
    xffCount: entries.length,
    xffClasses: entries.slice(-MAX_XFF_CLASSES).map(classify),
    xffTruncated: entries.length > MAX_XFF_CLASSES,
    socketClass: classify(req.socket && req.socket.remoteAddress),
    reqIpClass: classify(req.ip),
    reqIpSource: reqIpSource(req, entries),
    otherHeaders: present,
    ...requestIds(req),
  };
}

/** Middleware for POST LOGIN_PATH. Logs, then always calls next(). */
function proxyDiagnostics({ logger, maxEvents = MAX_EVENTS }) {
  let count = 0;
  return (req, res, next) => {
    try {
      if (count < maxEvents) {
        count += 1;
        logger.info({ reqId: req.id, proxyDiag: describe(req) }, 'proxy diagnostics');
        if (count === maxEvents) logger.warn('proxy diagnostics: event limit reached, no further lines until restart');
      }
    } catch {
      // A diagnostic must never affect the request.
    }
    next();
  };
}

/** Mounts the diagnostic when env.PROXY_DIAGNOSTICS is true. Returns whether it was mounted. */
function mountProxyDiagnostics(app, { env, logger }) {
  if (env.PROXY_DIAGNOSTICS !== true) return false;
  logger.warn({ trustProxy: app.get('trust proxy') }, 'proxy diagnostics ENABLED (temporary; set PROXY_DIAGNOSTICS=false when done)');
  app.post(LOGIN_PATH, proxyDiagnostics({ logger }));
  return true;
}

module.exports = { proxyDiagnostics, mountProxyDiagnostics, classify, normalize, describe, LOGIN_PATH, MAX_EVENTS, MAX_XFF_CLASSES };
