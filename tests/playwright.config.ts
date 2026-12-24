import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

const installedChrome = existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
export default defineConfig({
  testDir: '.',
  testMatch: 'browser.spec.ts',
  outputDir: '../test-results',
  reporter: 'line',
  timeout: 90_000,
  expect: { timeout: 30_000 },
  workers: 1,
  use: {
    baseURL: process.env.APP_URL ?? 'http://127.0.0.1:3000',
    browserName: 'chromium',
    channel: installedChrome ? 'chrome' : undefined,
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
})
