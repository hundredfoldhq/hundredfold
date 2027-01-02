/**
 * The notes editor on its development page, built and served here: no gateway is involved.
 *
 *   pnpm --filter @hundredfold/gateway-events build && pnpm exec playwright test -c playwright.notes-editor.config.ts
 */
import path from 'node:path'
import { defineConfig } from '@playwright/test'

const port = Number(process.env.HUNDREDFOLD_VERIFY_PORT ?? 8067)
const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS ?? path.join('/tmp', 'hundredfold-notes-editor-artifacts')
// HUNDREDFOLD_VERIFY_BROWSER picks the engine the journey drives: chromium (default), firefox or webkit.
const browserName = (process.env.HUNDREDFOLD_VERIFY_BROWSER ?? 'chromium') as 'chromium' | 'firefox' | 'webkit'

export default defineConfig({
  testDir: './e2e/notes-editor',
  testMatch: ['notes-editor.spec.ts', 'markdown.spec.ts', 'phone.spec.ts', 'composition.spec.ts', 'mends.spec.ts', 'actions.spec.ts', 'canvas-cut.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  outputDir: path.join(artifacts, 'playwright-results'),
  reporter: [['line']],
  use: { baseURL: `http://localhost:${port}`, browserName, headless: true, viewport: { width: 1200, height: 900 }, trace: 'off' },
  webServer: {
    command: `pnpm --filter @hundredfold/web run notes-editor --port ${port} --strictPort`,
    url: `http://localhost:${port}/dev/notes-editor.html`,
    reuseExistingServer: false,
    timeout: 300_000,
  },
})
