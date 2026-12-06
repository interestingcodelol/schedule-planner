import { defineConfig, devices } from '@playwright/test'

// Address-move tests: the previous and permanent addresses run as two local
// origins (see e2e-move/serve.mjs). Run with `npm run test:move`, which builds
// the three sites first.
export default defineConfig({
  testDir: './e2e-move',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 0,
  // Tests flip the shared previous-address server between builds, so they
  // run one at a time.
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    timezoneId: 'UTC',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: 'node e2e-move/serve.mjs',
    url: 'http://127.0.0.1:4301/__mode',
    timeout: 30_000,
    reuseExistingServer: false,
  },
})
