import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    timezoneId: 'UTC',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
    {
      name: 'mobile-360',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 800 },
        isMobile: true,
        hasTouch: true,
      },
    },
    // Safari's engine, where it is installed: WEBKIT=1 npm run test:visual
    ...(process.env.WEBKIT
      ? [
          { name: 'iphone', use: { ...devices['iPhone 15'] } },
          { name: 'iphone-small', use: { ...devices['iPhone SE'] } },
          { name: 'safari', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 1000 } } },
        ]
      : []),
  ],
  webServer: [
    {
      command: 'npm run preview -- --host 127.0.0.1 --port 4173',
      url: 'http://127.0.0.1:4173',
      timeout: 120_000,
      reuseExistingServer: false,
    },
    ...(process.env.BASELINE_URL
      ? [
          {
            command: 'npm run preview --prefix .visual-baseline -- --host 127.0.0.1 --port 4174',
            url: process.env.BASELINE_URL,
            timeout: 120_000,
            reuseExistingServer: false,
          },
        ]
      : []),
  ],
})
