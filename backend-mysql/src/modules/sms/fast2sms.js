'use strict';

/**
 * Fast2SMS client. Reproduces the request of the retired MongoDB backend exactly (its
 * sms.js, now removed from the repository): same URL, `authorization` header, and JSON
 * body { route:'q', message, language:'english', flash:0, numbers }.
 * Success is the provider's `return: true`, as in the legacy code.
 *
 * The network call goes through an injectable `transport` (fetch-compatible). Tests always
 * inject a fake. The real transport refuses to run when NODE_ENV=test, so a test can never
 * send a real SMS even if a fake is forgotten.
 */
const FAST2SMS_URL = 'https://www.fast2sms.com/dev/bulkV2';
// Engineering default: bounds the provider call so a row can't stay in `sending`
// anywhere near the 5-minute unknown-outcome threshold (AS7).
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ERROR_LENGTH = 500; // sms_notifications.error_message VARCHAR(500)

class SmsSendError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'SmsSendError';
    this.reason = reason; // provider_error | timeout
  }
}

function realTransport(url, init) {
  if (process.env.NODE_ENV === 'test') {
    return Promise.reject(new Error('Real SMS transport is disabled in tests'));
  }
  return fetch(url, init);
}

/** Never store the key, control characters, or unbounded provider text. */
function sanitize(text, apiKey) {
  return String(text)
    .split(apiKey)
    .join('[REDACTED]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, MAX_ERROR_LENGTH);
}

function createFast2SmsClient({ apiKey, transport = realTransport, timeoutMs = REQUEST_TIMEOUT_MS }) {
  async function send(mobile, message) {
    let res;
    try {
      res = await transport(FAST2SMS_URL, {
        method: 'POST',
        headers: { authorization: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ route: 'q', message, language: 'english', flash: 0, numbers: mobile }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new SmsSendError('timeout', 'Provider request timed out');
      }
      throw new SmsSendError('provider_error', sanitize(`Network error: ${err && err.message}`, apiKey));
    }
    let data;
    try {
      data = await res.json();
    } catch {
      throw new SmsSendError('provider_error', `Invalid provider response (HTTP ${res.status})`);
    }
    if (!data || !data.return) {
      throw new SmsSendError('provider_error', sanitize(`Provider rejected: ${JSON.stringify(data && data.message)}`, apiKey));
    }
    return { requestId: data.request_id ? String(data.request_id).slice(0, 100) : null };
  }
  return { send };
}

module.exports = { createFast2SmsClient, realTransport, sanitize, SmsSendError, FAST2SMS_URL, REQUEST_TIMEOUT_MS };
