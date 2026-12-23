// Simulated time for the 8-second "still sending" notice and the 60-second request timeout.
//
// page.clock (Playwright's simulated clock) drives the page's timers, so it covers the slow
// notice (a setTimeout in src/lib/slowNotice.js). It cannot drive the request timeout: axios
// sets XMLHttpRequest.timeout and the browser enforces that with its own internal timer
// (checked: 61 simulated seconds pass without the request timing out).
//
// installSimulatedTime() therefore also adds test-only instrumentation to the page: when a
// request is sent with XMLHttpRequest.timeout set, the value is recorded (so the test can
// check what the site asked for) and the timeout is moved onto the page's own setTimeout,
// which the simulated clock drives. When it elapses, the request receives the same 'timeout'
// event the browser would fire and is then cancelled. Application code is unchanged; only
// the timer that measures the minute is replaced.
const START = new Date('2026-01-01T09:00:00.000Z');

export async function installSimulatedTime(page) {
  await page.clock.install({ time: START });
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send;
    window.__e2eXhrTimeouts = [];
    XMLHttpRequest.prototype.send = function sendWithSimulatedTimeout(...args) {
      const ms = this.timeout;
      window.__e2eXhrTimeouts.push(ms);
      if (ms > 0) {
        const xhr = this;
        xhr.timeout = 0;
        const id = setTimeout(() => {
          if (xhr.readyState === XMLHttpRequest.DONE) return;
          xhr.dispatchEvent(new ProgressEvent('timeout'));
          xhr.abort();
        }, ms);
        xhr.addEventListener('loadend', () => clearTimeout(id));
      }
      return send.apply(this, args);
    };
  });
}

/**
 * Stops the simulated clock from following real time, so that runFor() alone moves it and a
 * boundary such as "not yet at 7 999 ms, shown at 8 000 ms" is exact. Call after page.goto().
 */
export async function pauseTime(page) {
  await page.clock.pauseAt(new Date(START.getTime() + 60_000));
}

/** Timeouts (ms) the page set on its requests, in order. */
export function requestTimeouts(page) {
  return page.evaluate(() => window.__e2eXhrTimeouts);
}
