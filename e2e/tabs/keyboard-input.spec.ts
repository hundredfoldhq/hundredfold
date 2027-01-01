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
  await page.goto('/', { waitUntil: 'networkidle' })
  const [chat] = await seededSessionIds(page)
  await page.goto(`/?session=${chat}`, { waitUntil: 'networkidle' })
  await expect(page.locator(`[data-chat-pane-session="${chat}"]`)).toBeVisible()
  return { page, chat: chat! }
}

test('letters typed straight after Ctrl+K all land in the palette, none in the field that had the focus', async ({ browser }) => {
  const { page, chat } = await openChat(browser)
  const composer = page.locator(`[data-chat-pane-session="${chat}"] textarea`)
  // The gap is on the first opening of a page, before the dialog's code has been asked for, so each round starts over.
  for (let round = 0; round < 4; round++) {
    await page.reload({ waitUntil: 'networkidle' })
    await composer.click()

    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('the quick brown fox')

    const field = page.getByRole('dialog').getByRole('textbox')
    await expect(field).toBeFocused()
    await expect(field).toHaveValue('the quick brown fox')
    await expect(composer).toHaveValue('')
  }
  await page.screenshot({ path: artifactPath('keyboard-palette-typed-ahead.png') })
  await page.context().close()
})

for (const entry of ['Rename', 'Pin tab', 'Close tab']) {
  test(`the first click on "${entry}" runs it in a tab menu opened from the keyboard`, async ({ browser }) => {
    const { page, chat } = await openChat(browser)
    const tab = page.locator(`[data-pane-tab-id="${chat}"]`)
    await tab.focus()
    await page.keyboard.press('Shift+F10')

    await page.getByRole('menuitem', { name: entry }).click()

    if (entry === 'Rename') await expect(page.locator('[data-pane-tab-rename]')).toBeFocused()
    else if (entry === 'Close tab') await expect(tab).toHaveCount(0)
    else await expect(tab).toContainText('pinned')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await page.context().close()
  })
}
