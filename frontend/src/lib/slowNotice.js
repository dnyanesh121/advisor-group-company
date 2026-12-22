import { SLOW_NOTICE_MS } from './enquiryApi.js';

/**
 * Calls onSlow once if a request is still running after `delayMs` (finding W2: the first
 * enquiry after a quiet spell can take up to a minute). Returns a function that cancels the
 * notice; call it when the request ends, whatever its outcome. It never retries anything.
 */
export function startSlowNotice(onSlow, { delayMs = SLOW_NOTICE_MS, timers = globalThis } = {}) {
  const id = timers.setTimeout(onSlow, delayMs);
  return () => timers.clearTimeout(id);
}
