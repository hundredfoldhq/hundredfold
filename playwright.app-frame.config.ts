/**
 * The frame a custom app runs in, inside an installed app and in a browser, in all three engines. It builds and serves what it needs, so
 * no gateway is involved:
 *
 *   pnpm --filter @hundredfold/gateway-events build && pnpm exec playwright test -c playwright.app-frame.config.ts
 */
import path from 'node:path'
import { defineConfig } from '@playwright/test'

const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS ?? path.join('/tmp', 'hundredfold-app-frame-artifacts')

export default defineConfig({
  testDir: './e2e/app-frame',
  globalSetup: './e2e/app-frame/frame-page.ts',
  workers: 3,
  retries: 0,
  timeout: 60_000,
  outputDir: path.join(artifacts, 'playwright-results'),
  reporter: [['line']],
  use: { headless: true, viewport: { width: 800, height: 700 }, serviceWorkers: 'block' },
  // Each as an installed app has it, and as a browser does.
  projects: (['chromium', 'firefox', 'webkit'] as const).flatMap((browserName) => [
    { name: browserName, use: { browserName } },
    { name: `${browserName}-tab`, use: { browserName }, metadata: { inBrowser: true } },
  ]),
})
