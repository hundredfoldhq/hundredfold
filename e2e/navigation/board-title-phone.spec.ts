import path from 'node:path'
import { expect, test } from '@playwright/test'

/**
 * The Todos board's title is its board switcher, so a phone has to show it whatever the motion setting.
 * Run it against a throwaway gateway seeded by `scripts/hundredfold-sandbox.sh`:
 *   HUNDREDFOLD_VERIFY_URL=http://127.0.0.1:<port> pnpm test:e2e board-title-phone
 */

const url = process.env.HUNDREDFOLD_VERIFY_URL
const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS

test.skip(!url, 'HUNDREDFOLD_VERIFY_URL is required')

for (const reducedMotion of ['reduce', 'no-preference'] as const) {
  test(`phone, reduced motion ${reducedMotion}: the board's title menu is visible and switches boards`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: url, viewport: { width: 390, height: 844 }, reducedMotion, serviceWorkers: 'block' })
    await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
    const page = await context.newPage()
    await page.goto('/todos/b/general')

    const switcher = page.getByTestId('board-switcher')
    await expect(switcher).toBeVisible()
    await expect(switcher).toBeInViewport({ ratio: 1 })
    if (artifacts) await page.screenshot({ path: path.join(artifacts, `board-title-${reducedMotion}.png`) })

    await switcher.click()
    const everything = page.getByTestId('board-menu-everything')
    await expect(everything).toBeVisible()
    if (artifacts) await page.screenshot({ path: path.join(artifacts, `board-menu-${reducedMotion}.png`), animations: 'disabled' })
    await everything.click()
    await expect(switcher).toHaveAccessibleName(/^Board: Everything/)
    await expect(switcher).toBeInViewport({ ratio: 1 })
    await context.close()
  })
}
