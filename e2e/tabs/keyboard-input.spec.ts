import { expect, test, type Browser, type Page } from '@playwright/test'
import { artifactPath, DESKTOP } from '../chat-grid-drop/chat-grid-drop.context'
import { gatewayToken, seededSessionIds } from '../chat-grid-drop/chat-grid-drop.helpers'

/**
 * Keys and clicks that follow a keyboard action straight away: none may be lost. Run against a throwaway sandbox by
 * scripts/verify-tabs.sh, in any engine (HUNDREDFOLD_VERIFY_BROWSER).
 */

/** A context on the sandbox showing one pane, with the first `count` seeded chats as its tabs and the first in front. */
async function openChat(browser: Browser, count = 1): Promise<{ page: Page; chat: string; others: string[] }> {
  const context = await browser.newContext({
    viewport: DESKTOP,
    screen: DESKTOP,
    extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` },
    recordVideo: { dir: artifactPath('videos'), size: DESKTOP },
  })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  // One navigation only, on a fresh context: nothing of the app is cached or warmed up when the test starts.
  const tabs = (await seededSessionIds(page)).slice(0, count)
  const [chat, ...others] = tabs
  await context.addInitScript((tabs) => {
    if (sessionStorage.getItem('keyboard-input-seeded')) return
    sessionStorage.setItem('keyboard-input-seeded', '1')
    localStorage.setItem('hundredfold-chat-split-layout', JSON.stringify({
      version: 2, auto: false, focusedGroupId: 'g1', focusHistory: [tabs[0]], pinned: [], nextId: 2, tabState: {},
      root: { type: 'group', id: 'g1', tabs, activeTab: tabs[0] },
    }))
  }, tabs)
  await page.goto(`/?session=${chat}`, { waitUntil: 'networkidle' })
  await expect(page.locator(`[data-chat-pane-session="${chat}"]`)).toBeVisible()
  return { page, chat: chat!, others }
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

    // Opened again on the same page, with everything loaded: the field is there at once and its keys are its own.
    await page.keyboard.press('ControlOrMeta+k')
    await expect(field).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+k')
    await expect(field).toBeFocused()
    await page.keyboard.type('again')
    await expect(field).toHaveValue('again')
    await page.keyboard.press('Escape')
    await expect(field).toHaveValue('')
    await page.context().close()
  }
})

test('after a tab is dragged, the first click in a tab menu opened from the keyboard runs the entry', async ({ browser }) => {
  const { page, chat, others: [other] } = await openChat(browser, 2)
  const tab = page.locator(`[data-pane-tab-id="${chat}"]`)
  const pane = page.locator(`[data-chat-grid-pane="${chat}"]`)
  const otherTab = page.locator(`[data-pane-tab-id="${other}"]`)
  // The second tab, dragged to the pane's right edge. A real pointer drag, which every engine turns into its own.
  const from = (await otherTab.boundingBox())!
  const to = (await pane.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 12, { steps: 4 })
  await page.mouse.move(to.x + to.width * 0.92, to.y + to.height * 0.4, { steps: 12 })
  await page.mouse.up()
  await expect(page.locator('[data-chat-grid-pane]')).toHaveCount(2)
  // The dropped chat takes the keyboard once it has drawn: before that, it would take it back from the tab.
  await expect(page.locator(`[data-chat-pane-session="${other}"] textarea`)).toBeFocused()

  await tab.focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Pin tab' }).click()

  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.locator(`[data-pane-tab-cell="${chat}"]`)).toHaveAttribute('data-pinned', 'true')
  await page.screenshot({ path: artifactPath('keyboard-tab-menu-after-drag.png') })
  await page.context().close()
})
