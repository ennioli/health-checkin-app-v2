import { defineConfig, devices } from '@playwright/test'

/**
 * The browser tests of the server build (`npm run test:e2e:server`). playwright.config.ts covers the GitHub
 * Pages build. e2e-server/setup.ts builds what they run against; each test starts its own server.
 */
export default defineConfig({
  testDir: './e2e-server',
  globalSetup: './e2e-server/setup.ts',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { trace: 'off' },
  projects: [
    { name: 'iphone', use: { ...devices['iPhone 13'] } },
    { name: 'macbook', use: { viewport: { width: 1280, height: 800 } } },
  ],
})
