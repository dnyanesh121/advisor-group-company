'use strict';

const PREFLIGHT_MAX_AGE_SECONDS = '600';

/**
 * CORS for the public enquiry endpoints (§5.3): allow-listed website origins only, POST only,
 * no credentials (the public endpoint uses no cookies).
 * - No Origin header (curl, server-to-server): allowed, no CORS headers added.
 * - Allowed Origin: echoed back; preflight answered with 204.
 * - Any other Origin: 403, and no CORS headers, so a browser cannot read the response.
 */
function publicCors(allowedOrigins) {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    res.vary('Origin');
    const origin = req.get('origin');
    const preflight = req.method === 'OPTIONS';
    if (!origin) return preflight ? res.status(204).end() : next();
    if (!allowed.has(origin)) {
      return res.status(403).json({ success: false, code: 'ORIGIN_NOT_ALLOWED', message: 'Origin not allowed', requestId: req.id });
    }
    res.set('Access-Control-Allow-Origin', origin);
    if (!preflight) return next();
    if ((req.get('access-control-request-method') || '').toUpperCase() !== 'POST') {
      return res.status(403).json({ success: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed', requestId: req.id });
    }
    res.set({
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': PREFLIGHT_MAX_AGE_SECONDS,
    });
    return res.status(204).end();
  };
}

module.exports = { publicCors };
