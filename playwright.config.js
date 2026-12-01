/**
 * End-to-end tests (Phase 1): the real client app in a real browser against a real server.
 *
 *   npm run test:e2e
 *
 * Builds the client, starts tests/e2e/server.js (fresh database, known users) and runs
 * tests/e2e/*.spec.js. On Windows the tests use Microsoft Edge, which is always installed;
 * elsewhere they use Chrome, or the browser in HMS_E2E_BROWSER (a path to the executable).
 */
import { defineConfig, devices } from '@playwright/test';
import { E2E } from './tests/e2e/fixtures.js';

const browser = process.env.HMS_E2E_BROWSER
  ? { launchOptions: { executablePath: process.env.HMS_E2E_BROWSER } }
  : { channel: process.platform === 'win32' ? 'msedge' : 'chrome' };

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.spec.js',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: E2E.baseURL,
    locale: 'en-KE',
    timezoneId: 'Africa/Nairobi',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...browser,
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], ...browser },
      testIgnore: 'mobile.spec.js',
    },
    {
      name: 'tablet',
      use: { viewport: { width: 800, height: 1100 }, hasTouch: true, ...browser },
      testMatch: 'mobile.spec.js',
    },
  ],
  webServer: {
    command: 'node tests/e2e/server.js',
    url: `${E2E.baseURL}/health/ready`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
  },
});
