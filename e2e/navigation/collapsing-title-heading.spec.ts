import path from 'node:path'
import { expect, test } from '@playwright/test'

/**
 * A page has one level-1 heading. On a collapsing page that holds whether its large title is on screen or the
 * inline bar stands in.
 * Run it against a throwaway gateway seeded by `scripts/hundredfold-sandbox.sh`:
 *   HUNDREDFOLD_VERIFY_URL=http://127.0.0.1:<port> pnpm test:e2e collapsing-title-heading
 */

const url = process.env.HUNDREDFOLD_VERIFY_URL
const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS

test.skip(!url, 'HUNDREDFOLD_VERIFY_URL is required')

// Each with something from the body, so the count is taken once the body is there.
const pages = [
  // First, while no tab is in front behind the sheet: getByRole does not know that what is behind it is inert.
  { route: '/more', title: 'More', ready: 'Appearance' },
  { route: '/org', title: 'Organization' },
  { route: '/skills', title: 'Skills' },
  { route: '/logs', title: 'Activity Console' },
  { route: '/limits', title: 'Engines' },
  { route: '/cron/no-such-job', title: 'Cron', ready: 'Job not found' },
  { route: '/settings/apps', title: 'Apps', ready: 'No apps yet' },
  // A skill that ships with every gateway, whose document opens with a `#` heading.
  { route: '/skills/management', title: 'management', ready: 'ships with Hundredfold' },
  { route: '/todos/ZZZ-999', title: "ZZZ-999 doesn't exist (anymore).", ready: "doesn't exist" },
  { route: '/skills/no-such-skill', title: 'no-such-skill', ready: 'Skill not found' },
  // Below 640px the section list, and its heading with it, is not beside the section.
  { route: '/settings/logging', title: { narrow: 'Logging', wide: 'Settings' } },
]
const screens = [
  { name: 'phone, reduced motion reduce', viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' },
  { name: 'phone, reduced motion no-preference', viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference' },
  // Wide enough for the Settings section list to sit beside the section, still below desktop.
  { name: 'tablet', viewport: { width: 900, height: 900 }, reducedMotion: 'no-preference' },
  { name: 'tablet, reduced motion reduce', viewport: { width: 900, height: 900 }, reducedMotion: 'reduce' },
  { name: 'desktop', viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' },
  { name: 'desktop, reduced motion reduce', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' },
] as const

for (const { name, viewport, reducedMotion } of screens) {
  test(`${name}: each page has exactly one level-1 heading`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: url, viewport, reducedMotion, serviceWorkers: 'block' })
    await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
    const page = await context.newPage()
    for (const { route, title, ready } of pages) {
      await page.goto(route)
      if (ready) await expect(page.getByText(ready).first()).toBeVisible()
      // getByRole reads the accessibility tree's view: a display:none heading does not count.
      const headings = page.getByRole('heading', { level: 1 })
      await expect(headings).toHaveCount(1)
      await expect(headings).toHaveAccessibleName(typeof title === 'string' ? title : title[viewport.width < 640 ? 'narrow' : 'wide'])
      if (artifacts) await page.screenshot({ path: path.join(artifacts, `${route.slice(1).replaceAll('/', '-')}-${viewport.width}-${reducedMotion}.png`), animations: 'disabled' })
    }
    await context.close()
  })
}

test('phone: turning reduced motion off measures the large title again', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: url, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  await page.goto('/limits')
  const scroll = page.getByRole('region', { name: 'Page content' })
  const distance = () => scroll.evaluate((element) => Number.parseFloat(element.style.getPropertyValue('--hundredfold-collapse-distance')))
  // Out of flow, the title is a 1px box.
  await expect.poll(distance).toBe(1)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(distance).toBeGreaterThan(20)
  await context.close()
})
