import path from 'node:path'
import { defineConfig } from '@playwright/test'

const baseURL = process.env.HUNDREDFOLD_VERIFY_BASE_URL ?? 'http://127.0.0.1:8060'
// HUNDREDFOLD_VERIFY_BROWSER picks the engine the journey drives: chromium (default), firefox or webkit.
const browserName = (process.env.HUNDREDFOLD_VERIFY_BROWSER ?? 'chromium') as 'chromium' | 'firefox' | 'webkit'
const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS ?? path.join('/tmp', 'hundredfold-phone-artifacts')

export default defineConfig({
  testDir: './e2e/phone',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  outputDir: path.join(artifacts, 'playwright-results'),
  reporter: [['line']],
  use: {
    baseURL,
    browserName,
    headless: true,
    trace: 'off',
    screenshot: 'only-on-failure',
    // A service worker would answer reads a test holds back.
    serviceWorkers: 'block',
    ...(process.env.HUNDREDFOLD_VERIFY_EXECUTABLE ? { launchOptions: { executablePath: process.env.HUNDREDFOLD_VERIFY_EXECUTABLE } } : {}),
  },
})
