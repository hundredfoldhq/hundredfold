import { expect, test } from '@playwright/test'

/**
 * A document's "Footnotes" label is for screen readers alone. Going to it (find in page, heading navigation)
 * has to scroll the document, never a frame around it that cannot be scrolled back.
 * Run it against a throwaway gateway seeded by `scripts/hundredfold-sandbox.sh`:
 *   HUNDREDFOLD_VERIFY_URL=http://127.0.0.1:<port> pnpm test:e2e footnotes-label-scroll
 */

const url = process.env.HUNDREDFOLD_VERIFY_URL

test.skip(!url, 'HUNDREDFOLD_VERIFY_URL is required')

const content = `${Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n')}\n\nA claim[^1].\n\n[^1]: The note.\n`

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`${viewport.width}px: going to the footnotes label scrolls the document alone`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: url, viewport, serviceWorkers: 'block' })
    await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
    const page = await context.newPage()
    await page.route('**/api/skills/long-document', (route) => route.fulfill({ json: { name: 'long-document', content, shipped: false } }))
    await page.goto('/skills/long-document')

    const label = page.getByRole('heading', { name: 'Footnotes' })
    await label.evaluate((element) => element.scrollIntoView())

    await expect(page.getByText('The note.')).toBeInViewport()
    // What has moved although the reader cannot scroll it back.
    const stuck = await page.evaluate(() => [...document.querySelectorAll('*')]
      .filter((element) => element.scrollTop > 0 && (element === document.documentElement || getComputedStyle(element).overflowY === 'hidden'))
      .map((element) => `${element.tagName.toLowerCase()}.${element.className}`))
    expect(stuck).toEqual([])
    await context.close()
  })
}
