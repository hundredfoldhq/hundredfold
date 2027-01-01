/** An app that is starting, whatever becomes of the one beside it. */
import { expect, test } from '@playwright/test'
import { openFramePage, said, type TestApp } from './frame-page'

const app = (name: string): TestApp => ({ name, source: `import { React } from '@hundredfold/app'
export default () => React.createElement('p', null, 'The app')` })

for (const what of ['closed', 'moved'] as const) {
  test(`an app starts, as one that opened with it is ${what}`, async ({ page }) => {
    await openFramePage(page, [app('one'), app('two')], { wait: true }, { really: true, script: { takes: 800 } })
    await page.waitForTimeout(400)
    await page.evaluate((how) => {
      const box = document.querySelector('[data-app="one"]')!
      if (how === 'closed') box.remove()
      else document.body.append(box)
    }, what)
    await expect.poll(() => said(page), { timeout: 5_000 }).toContain('two loaded')
    if (what === 'moved') await expect.poll(() => said(page), { timeout: 5_000 }).toContain('one loaded')
  })
}

test('an app that never starts is given up, and is asked for three times at most', async ({ page }) => {
  let asked = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/app-frame.js')) asked += 1
  })
  await openFramePage(page, [app('one')], { script: true })
  await expect.poll(() => said(page), { timeout: 14_000 }).toEqual(['one stopped: late'])
  expect(asked).toBe(3)
  await expect(page.locator('iframe')).toHaveCount(0)
})
