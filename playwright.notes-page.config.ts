import path from 'node:path'
import { defineConfig } from '@playwright/test'

const baseURL = process.env.HUNDREDFOLD_VERIFY_BASE_URL ?? 'http://127.0.0.1:8393'
// HUNDREDFOLD_VERIFY_BROWSER picks the engine the journey drives: chromium (default), firefox or webkit.
const browserName = (process.env.HUNDREDFOLD_VERIFY_BROWSER ?? 'chromium') as 'chromium' | 'firefox' | 'webkit'
const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS ?? path.join('/tmp', 'hundredfold-notes-page-artifacts')

export default defineConfig({
  testDir: './e2e/notes-page',
  // The stand-in is the web app's own, and imports a package that is built for `import` alone.
  tsconfig: './e2e/notes-page/tsconfig.json',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: path.join(artifacts, 'playwright-results'),
  reporter: [['line']],
  use: { baseURL, browserName, headless: true, trace: 'off', screenshot: 'only-on-failure' },
})
