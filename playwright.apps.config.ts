import path from 'node:path'
import { defineConfig } from '@playwright/test'

const baseURL = process.env.HUNDREDFOLD_VERIFY_URL ?? 'http://127.0.0.1:8060'
// HUNDREDFOLD_VERIFY_BROWSER picks the engine: chromium (default), firefox or webkit.
const browserName = (process.env.HUNDREDFOLD_VERIFY_BROWSER ?? 'chromium') as 'chromium' | 'firefox' | 'webkit'
const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS ?? path.join('/tmp', 'hundredfold-apps-artifacts')

/** Custom apps in the dashboard, against a throwaway gateway, with sign-in or without.
 *  `e2e/apps/run.sh` sets one up and runs these. */
export default defineConfig({
  testDir: './e2e/apps',
  workers: 1,
  retries: 0,
  timeout: 60_000,
  outputDir: path.join(artifacts, 'playwright-results'),
  reporter: [['line']],
  use: { baseURL, browserName, headless: true, serviceWorkers: 'block' },
})
