/** What a frame is told of where the dashboard is, whose address can name a chat or hold search words. */
import { expect, test } from '@playwright/test'
import { openFramePage, said, type TestApp } from './frame-page'

const app: TestApp = {
  name: 'one',
  source: `import { React } from '@hundredfold/app'
top.postMessage({ says: 'referrer "' + document.referrer + '"' }, '*')
export default () => React.createElement('p', null, 'The app')`,
}

test('a frame is told nothing of the address the dashboard is at, moved too', async ({ page }) => {
  await openFramePage(page, [app], {}, { really: true, address: '/chat/some-chat?q=search+words' })
  const told = async () => (await said(page)).filter((line) => line.startsWith('referrer '))
  await expect.poll(told).toEqual(['referrer ""'])

  // Moved, it loads its page again, from wherever the dashboard is by then.
  await page.evaluate(() => {
    history.pushState(null, '', '/todos/some-todo?view=board')
    document.body.append(document.querySelector('[data-app="one"]')!)
  })
  await expect.poll(told).toEqual(['referrer ""', 'referrer ""'])
})
