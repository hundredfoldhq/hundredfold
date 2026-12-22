import path from 'node:path'
import { defineConfig } from '@playwright/test'

const baseURL = process.env.HUNDREDFOLD_VERIFY_BASE_URL ?? 'http://127.0.0.1:8060'
const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS ?? path.join('/tmp', 'hundredfold-pdf-viewer-artifacts')
// A host whose Playwright browser build differs from the one installed names the Chromium to run.
const executablePath = process.env.HUNDREDFOLD_VERIFY_CHROMIUM

export default defineConfig({
  testDir: './e2e/pdf-viewer',
  testMatch: ['pdf-viewer.spec.ts', 'files-tab-thumbnails.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  outputDir: path.join(artifacts, 'playwright-results'),
  reporter: [['line']],
  use: { baseURL, headless: true, trace: 'off', ...(executablePath ? { launchOptions: { executablePath } } : {}) },
})
