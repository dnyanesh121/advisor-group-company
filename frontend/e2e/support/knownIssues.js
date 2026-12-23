// Known accessibility and mobile issues of the CURRENT site, found by these tests. They need a
// change to the site (CSS or components), which is outside the tests' remit, so they are
// listed here, each with exactly where it occurs, instead of being ignored.
//
// How the tests use this list (e2e/support/a11y.js):
//   - a violation or failed check that is NOT listed fails the test;
//   - a listed issue must still occur exactly as described: once it is fixed (or changes), the
//     test fails and asks for the entry to be removed or corrected, so the list cannot go stale;
//   - every listed issue a test meets is recorded on that test as a "known-issue" annotation
//     (visible in the HTML report);
//   - E2E_A11Y_STRICT=1 treats every listed issue as a failure (the list is ignored).
// Entry shape: 'ID': { summary, where, fix, axe?: { rule, selector } } — `axe` lets an axe-core
// violation on elements matching `selector` count as this issue (support/a11y.js).
//
// Empty: the five issues found in Phase 3 (A11Y-1 error text contrast, A11Y-2 footer link target
// size, MOB-1 and MOB-2 phone button/field heights, MOB-3 refused-submission summary out of view
// on phones) were fixed in the accessibility remediation and pass in strict mode.
export const KNOWN_ISSUES = Object.freeze({});

export const STRICT = process.env.E2E_A11Y_STRICT === '1';
