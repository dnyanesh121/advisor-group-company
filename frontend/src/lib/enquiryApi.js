import axios from 'axios';

/**
 * Shared client for the public enquiry API (backend-mysql: POST /api/contact).
 *
 * - The API base URL comes only from VITE_API_URL (set at build time; locally in
 *   frontend/.env.local). There is deliberately NO fallback to another backend: when the
 *   variable is missing or invalid, every submission fails with a clear configuration error.
 * - submitEnquiry() never throws. It always resolves with one of:
 *     { ok: true,  id }                                   id: the enquiry id, or null
 *     { ok: false, kind, message, fieldErrors }           message: safe to show to visitors
 *   kind: config | validation | rate_limit | forbidden | too_large | unsupported |
 *         server | unavailable | timeout | network
 * - User-facing messages never contain server internals. Nothing about the enquiry
 *   (name, mobile, email, message) is ever logged.
 */

export const ENQUIRY_PATH = '/api/contact';
export const REQUEST_TIMEOUT_MS = 15000;

const HELPLINE = '1800-890-9195';

// Backend field names (backend-mysql/src/modules/enquiries/submission.js) → form labels.
const FIELD_LABELS = {
  name: 'Name',
  mobile: 'Mobile number',
  email: 'Email',
  interest: 'Interested in',
  subject: 'Subject',
  message: 'Message',
};

export const MESSAGES = Object.freeze({
  config: `Our enquiry service is not available right now. Please call us on ${HELPLINE}.`,
  configDev: 'Enquiry API is not configured: set VITE_API_URL (for example in frontend/.env.local) and restart Vite.',
  validation: 'Please check your details and try again.',
  rateLimit: `Too many enquiries from your network. Please try again in a few minutes or call ${HELPLINE}.`,
  forbidden: `We couldn't accept your enquiry from this page. Please try again later or call ${HELPLINE}.`,
  tooLarge: 'Your message is too long. Please shorten it and try again.',
  server: `Something went wrong on our side. Please try again later or call ${HELPLINE}.`,
  // 503: the API answered but its database did not in time (finding B4). Sending the same
  // enquiry again is safe: the API recognises an identical recent enquiry and never saves it twice.
  unavailable: `Our system is busy right now and your enquiry was not confirmed. Please try again in a minute or call ${HELPLINE}.`,
  timeout: 'The request took too long. Please check your connection and try again.',
  network: "We couldn't reach our server. Please check your internet connection and try again.",
});

/** "http(s)://host[:port][/path]" without trailing slashes, or null if missing or invalid. */
export function normalizeBaseUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return trimmed;
}

function failure(kind, message, fieldErrors = []) {
  return { ok: false, kind, message, fieldErrors };
}

/** Backend validation errors, limited to known form fields and short plain messages. */
function safeFieldErrors(data) {
  const errors = data && Array.isArray(data.errors) ? data.errors : [];
  return errors
    .filter((e) => e && Object.hasOwn(FIELD_LABELS, e.field) && typeof e.message === 'string' && e.message.length <= 200)
    .map((e) => ({ field: e.field, message: e.message }));
}

function validationMessage(fieldErrors) {
  if (fieldErrors.length === 0) return MESSAGES.validation;
  const details = fieldErrors.map((e) => `${FIELD_LABELS[e.field]}: ${e.message.replace(/\.?$/, '.')}`);
  return `${MESSAGES.validation} ${details.join(' ')}`;
}

function isTimeout(err) {
  return err && (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT');
}

/** Maps an HTTP response to the shared result shape. */
function fromResponse(status, data) {
  if (status >= 200 && status < 300) {
    const id = data && data.data && typeof data.data.id === 'string' ? data.data.id : null;
    return { ok: true, id };
  }
  if (status === 400) {
    const fieldErrors = safeFieldErrors(data);
    return failure('validation', validationMessage(fieldErrors), fieldErrors);
  }
  // Always our own text: a server-supplied message is never shown (security hardening 8.3).
  if (status === 429) return failure('rate_limit', MESSAGES.rateLimit);
  if (status === 403) return failure('forbidden', MESSAGES.forbidden);
  if (status === 413) return failure('too_large', MESSAGES.tooLarge);
  if (status === 415) return failure('unsupported', MESSAGES.server);
  if (status === 503) return failure('unavailable', MESSAGES.unavailable);
  return failure('server', MESSAGES.server);
}

/**
 * Builds a client. The default export below reads Vite's build-time variables; tests
 * pass their own values and a fake `http`.
 */
export function createEnquiryClient({ baseUrl, isProd = false, http = axios, timeoutMs = REQUEST_TIMEOUT_MS, logger = console } = {}) {
  async function submit(payload) {
    const base = normalizeBaseUrl(baseUrl);
    if (!base) {
      // Configuration problem only; no enquiry data is logged.
      logger.error('[enquiryApi] VITE_API_URL is missing or invalid; enquiries cannot be sent.');
      return failure('config', isProd ? MESSAGES.config : MESSAGES.configDev);
    }

    const body = { ...payload, name: typeof payload?.name === 'string' ? payload.name.trim() : '' };
    if (!body.name) {
      const fieldErrors = [{ field: 'name', message: 'Name is required' }];
      return failure('validation', validationMessage(fieldErrors), fieldErrors);
    }

    try {
      const res = await http.post(`${base}${ENQUIRY_PATH}`, body, {
        timeout: timeoutMs,
        headers: { 'Content-Type': 'application/json' },
        // Every HTTP status is handled in fromResponse; only network errors throw.
        validateStatus: () => true,
      });
      return fromResponse(res.status, res.data);
    } catch (err) {
      return isTimeout(err) ? failure('timeout', MESSAGES.timeout) : failure('network', MESSAGES.network);
    }
  }
  return { submitEnquiry: submit };
}

function viteConfig() {
  const env = import.meta.env || {};
  return { baseUrl: env.VITE_API_URL, isProd: Boolean(env.PROD) };
}

/** Submits one enquiry to `${VITE_API_URL}/api/contact`. Never throws; see the result shape above. */
export function submitEnquiry(payload) {
  return createEnquiryClient(viteConfig()).submitEnquiry(payload);
}
