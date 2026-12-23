// Browser (E2E) tests: npm run test:e2e. Specs live in e2e/ (*.spec.js), apart from the
// node --test unit tests in tests/.
//
// The web server step builds the site into dist-e2e/ with VITE_API_URL=https://api.e2e.test
// (a reserved test name: the tests answer it in the browser, e2e/support/mockApi.js) and
// serves it with the production _headers and _redirects (e2e/support/server.mjs). No test
// talks to a real API, and none can: every other external request is blocked
// (e2e/support/fixtures.js).
//
// A second build, dist-e2e-noapi/, has no VITE_API_URL at all: the "no-api-build" project
// checks the forms' "service not available" state against it (no-api-build.spec.js).
import { defineConfig, devices } from '@playwright/test';
import { DEFAULT_PORT, E2E_API_ORIGIN } from './e2e/support/server.mjs';

const PORT = Number.parseInt(process.env.E2E_PORT || `${DEFAULT_PORT}`, 10);
const NO_API_PORT = PORT + 1;
const NO_API_SPEC = '**/no-api-build.spec.js';
const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.js',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: CI,
  // In CI a failed test is run once more only to record a trace: a test that then passes still
  // fails the run (failOnFlakyTests), so a flaky test cannot slip through as a pass.
  retries: CI ? 1 : 0,
  failOnFlakyTests: CI,
  reporter: CI
    ? [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'playwright-report/results.json' }]]
    : 'list',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    serviceWorkers: 'block',
    trace: 'on-first-retry',
  },
  projects: [
    { name: 'chromium-desktop', testIgnore: NO_API_SPEC, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'no-api-build',
      testMatch: NO_API_SPEC,
      use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${NO_API_PORT}` },
    },
  ],
  webServer: [
    {
      command: 'npx vite build --outDir dist-e2e --emptyOutDir --logLevel warn && node e2e/support/server.mjs',
      url: `http://127.0.0.1:${PORT}/`,
      // Never reuse a server already on the port: it could be a dev server for the real API.
      reuseExistingServer: false,
      timeout: 120_000,
      env: { VITE_API_URL: E2E_API_ORIGIN, E2E_PORT: `${PORT}`, E2E_BUILD: 'mock' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // VITE_API_URL is set empty so that neither the shell nor a .env file can supply one; the
      // server refuses the build if it names any API.
      command: 'npx vite build --outDir dist-e2e-noapi --emptyOutDir --logLevel error && node e2e/support/server.mjs',
      url: `http://127.0.0.1:${NO_API_PORT}/`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { VITE_API_URL: '', E2E_PORT: `${NO_API_PORT}`, E2E_BUILD: 'noapi' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
