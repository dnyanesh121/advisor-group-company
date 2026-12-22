// Slow-request notice for the enquiry forms (finding W2). Fake timers only.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSlowNotice } from '../src/lib/slowNotice.js';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (...p) => readFileSync(join(src, ...p), 'utf8');

test('the notice fires once at 8 s, not before', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let calls = 0;
    startSlowNotice(() => calls++);
    mock.timers.tick(7999);
    assert.equal(calls, 0);
    mock.timers.tick(1);
    assert.equal(calls, 1);
    mock.timers.tick(60000);
    assert.equal(calls, 1);
  } finally {
    mock.timers.reset();
  }
});

test('cancelling (the request ended) stops the notice; a custom delay is honoured', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let calls = 0;
    const cancel = startSlowNotice(() => calls++);
    mock.timers.tick(5000);
    cancel();
    mock.timers.tick(10000);
    assert.equal(calls, 0);
    startSlowNotice(() => calls++, { delayMs: 100 });
    mock.timers.tick(100);
    assert.equal(calls, 1);
  } finally {
    mock.timers.reset();
  }
});

// awaitedCalls: Contactus calls submitEnquiry once; Getintouch calls onSubmit once, whose
// default (saveContact) calls submitEnquiry once.
for (const [name, file, success, awaitedCalls] of [
  ['Contactus (service pages)', ['components', 'Contactus.jsx'], /if \(result\.ok\) \{[\s\S]*?setForm\(initial\);[\s\S]*?\} else \{/, ['submitEnquiry']],
  ['Getintouch (/contact-us)', ['components', 'ContactUs', 'Getintouch.jsx'], /await onSubmit\(values\);[\s\S]*?setForm\(INITIAL\);[\s\S]*?\} catch/, ['submitEnquiry', 'onSubmit']],
]) {
  test(`${name}: slow notice in the status line, cancelled when sending ends; fields kept on error; one request`, () => {
    const jsx = read(...file);
    assert.match(jsx, /import \{ startSlowNotice \} from '[./]+lib\/slowNotice';/);
    assert.equal((jsx.match(/startSlowNotice\(/g) || []).length, 1);
    assert.match(jsx, /finally \{\s*cancelSlowNotice\(\);/, 'cancelled whatever the outcome');
    assert.match(jsx, /MESSAGES\.slow/);
    assert.match(jsx, /role="status" aria-live="polite"/);
    // The form is cleared only after a confirmed success, so every input survives an error.
    assert.equal((jsx.match(/setForm\((initial|INITIAL)\)/g) || []).length, 1);
    assert.match(jsx, success);
    // No automatic retry: one request per submit, no loops or timers around it.
    assert.deepEqual([...jsx.matchAll(/await (submitEnquiry|onSubmit)\(/g)].map((m) => m[1]), awaitedCalls);
    assert.doesNotMatch(jsx, /\b(retry|retries|setInterval)\b/i);
  });
}
