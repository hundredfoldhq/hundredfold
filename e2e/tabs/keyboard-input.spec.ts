import { expect, test, type Browser, type Page } from '@playwright/test'
import { artifactPath, DESKTOP } from '../chat-grid-drop/chat-grid-drop.context'
import { gatewayToken, seededSessionIds } from '../chat-grid-drop/chat-grid-drop.helpers'

/**
 * Keys and clicks that follow a keyboard action straight away: none may be lost. Run against a throwaway sandbox by
 * scripts/verify-tabs.sh, in any engine (HUNDREDFOLD_VERIFY_BROWSER).
 */

/** A context on the sandbox showing one chat in one pane. */
async function openChat(browser: Browser): Promise<{ page: Page; chat: string }> {
  const context = await browser.newContext({
    viewport: DESKTOP,
    screen: DESKTOP,
    extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` },
    recordVideo: { dir: artifactPath('videos'), size: DESKTOP },
  })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  // One navigation only, on a fresh context: nothing of the app is cached or warmed up when the test starts.
  const [chat] = await seededSessionIds(page)
  await page.goto(`/?session=${chat}`, { waitUntil: 'networkidle' })
  await expect(page.locator(`[data-chat-pane-session="${chat}"]`)).toBeVisible()
  return { page, chat: chat! }
}

test('letters typed straight after Ctrl+K all land in the palette, none in the field that had the focus', async ({ browser }) => {
  // The gap is on a page's first opening, before the dialog's code has been asked for, so every round is a new page.
  for (let round = 0; round < 4; round++) {
    const { page, chat } = await openChat(browser)
    const composer = page.locator(`[data-chat-pane-session="${chat}"] textarea`)
    await composer.focus()

    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('the quick brown fox')

    const field = page.getByRole('dialog').getByRole('textbox')
    await expect(field).toBeFocused()
    await expect(field).toHaveValue('the quick brown fox')
    await expect(composer).toHaveValue('')
    await page.screenshot({ path: artifactPath('keyboard-palette-typed-ahead.png') })
    await page.context().close()
  }
})

test('after a tab is dragged, the first click in a tab menu opened from the keyboard runs the entry', async ({ browser }) => {
  const { page, chat } = await openChat(browser)
  const tab = page.locator(`[data-pane-tab-id="${chat}"]`)
  const pane = page.locator(`[data-chat-grid-pane="${chat}"]`)
  const [, other] = await seededSessionIds(page)
  const otherTab = page.locator(`[data-pane-tab-id="${other}"]`)
  // A second chat, opened from the list beside the first, and its tab dragged to the pane's right edge. A real pointer
  // drag, which every engine turns into its own drag and drop.
  await page.getByRole('complementary').getByText('Delegation flow').click()
  await expect(otherTab).toBeVisible()
  const from = (await otherTab.boundingBox())!
  const to = (await pane.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 12, { steps: 4 })
  await page.mouse.move(to.x + to.width * 0.92, to.y + to.height * 0.4, { steps: 12 })
  await page.mouse.up()
  await expect(page.locator('[data-chat-grid-pane]')).toHaveCount(2)

  await tab.focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Pin tab' }).click()

  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.locator(`[data-pane-tab-cell="${chat}"]`)).toHaveAttribute('data-pinned', 'true')
  await page.screenshot({ path: artifactPath('keyboard-tab-menu-after-drag.png') })
  await page.context().close()
})
