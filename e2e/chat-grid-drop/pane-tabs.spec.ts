import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { artifactPath, openGridPage } from './chat-grid-drop.context'
import { seededSessionIds } from './chat-grid-drop.helpers'

/**
 * Tabbed chats within a pane, driven the way an operator does it: a sidebar click previews, a
 * double-click keeps, tabs re-order and travel by drag, and an edge drop splits the pane.
 */

const strip = (page: Page) => page.getByTestId('pane-tab-strip')
const tab = (scope: Page | Locator, sessionId: string) => scope.locator(`[data-pane-tab-id="${sessionId}"]`)
/** The pill a tab sits in, which carries the flags it is drawn by (preview, pinned, active). */
const cell = (scope: Page | Locator, sessionId: string) => scope.locator(`[data-pane-tab-cell="${sessionId}"]`)
/** The strip of the group that holds this chat, wherever that group's shown chat is. */
const stripWith = (page: Page, sessionId: string) => page.getByTestId('pane-tab-strip').filter({ has: page.locator(`[data-pane-tab-id="${sessionId}"]`) })
const pane = (page: Page, sessionId: string) => page.locator(`[data-chat-grid-pane]:has([data-chat-pane-session="${sessionId}"])`)
const tabIds = (scope: Locator) => scope.locator('[data-pane-tab-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-pane-tab-id')))


/**
 * A page that starts from exactly one chat. The app opens the newest chat on a bare visit and
 * persists its own layout from an effect, so seeding storage on a live page loses that race; the
 * layout is instead cleared, and the working set seeded, before the app's first script. The
 * sessionStorage flag keeps a reload from re-seeding, so persistence is what the reload shows.
 */
async function openWithChat(browser: Browser, options: { video?: boolean; theme?: 'light' | 'dark' }) {
  const { context, page: bare } = await openGridPage(browser, { ...options, clearWorkingSet: true, reducedMotion: true })
  const ids = await seededSessionIds(bare)
  await bare.close()
  await context.addInitScript((first: string) => {
    if (sessionStorage.getItem('pane-tabs-seeded')) return
    sessionStorage.setItem('pane-tabs-seeded', '1')
    localStorage.removeItem('hundredfold-chat-split-layout')
    localStorage.setItem('hundredfold-chat-working-set', JSON.stringify({ version: 1, sessionIds: [first], focusedId: first, focusHistory: [first] }))
  }, ids[0])
  const page = await context.newPage()
  // Playwright dismisses dialogs on its own, which would hide a stray confirm(); record them instead.
  const dialogs: string[] = []
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss() })
  await page.goto(`/?session=${ids[0]}`, { waitUntil: 'networkidle' })
  await expect(pane(page, ids[0])).toBeVisible()
  return { context, page, ids, dialogs }
}

/** Renames a chat from its tab's context menu, as an operator does, and waits for the new title to show. */
async function renameFromTabMenu(page: Page, sessionId: string, title: string, shown: string): Promise<void> {
  await tab(page, sessionId).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const input = tab(page, sessionId).getByLabel('Rename tab')
  await expect(input).toBeFocused()
  await input.fill(title)
  await page.keyboard.press('Enter')
  await expect(tab(page, sessionId).locator('[data-pane-tab-title]')).toContainText(shown)
}

/** The seeded sessions are looked up by title, and the sandbox is shared: put a renamed one back. */
const restoreTitle = (page: Page, sessionId: string, title: string) => renameFromTabMenu(page, sessionId, title, title.replace(/^#\d+ - /, ''))

async function openFromSidebar(page: Page, sessionId: string): Promise<void> {
  await page.locator(`[data-chat-session-row="${sessionId}"]`).first().click()
  await expect(pane(page, sessionId)).toBeVisible()
}

/** A real pointer drag, slow enough for the drop surface to measure and show its overlay. */
async function drag(page: Page, from: Locator, to: { x: number; y: number }): Promise<void> {
  const box = await from.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 18 })
  await page.waitForTimeout(150)
  await page.mouse.move(to.x + 0.5, to.y + 0.5, { steps: 2 })
  await page.waitForTimeout(150)
  await page.mouse.up()
  await page.waitForTimeout(350)
}

async function pointIn(locator: Locator, fx: number, fy: number): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return { x: box!.x + box!.width * fx, y: box!.y + box!.height * fy }
}

test('sidebar clicks preview, double-click keeps, and the strip re-orders and closes', async ({ browser }) => {
  const { context, page, ids: [a, b, c, d], dialogs } = await openWithChat(browser, { video: true })
  // A lone chat has its strip too, with the one tab.
  await expect.poll(() => tabIds(strip(page))).toEqual([a])

  await openFromSidebar(page, b)
  await expect(strip(page)).toHaveCount(1)
  await expect.poll(() => tabIds(strip(page))).toEqual([a, b])
  await expect(cell(page, b)).toHaveAttribute('data-preview', 'true')
  await expect(tab(page, b)).toHaveAttribute('aria-selected', 'true')

  await openFromSidebar(page, c)
  await expect.poll(() => tabIds(strip(page))).toEqual([a, c])

  await tab(page, c).dblclick()
  await expect(cell(page, c)).not.toHaveAttribute('data-preview', 'true')
  await openFromSidebar(page, d)
  await expect.poll(() => tabIds(strip(page))).toEqual([a, c, d])
  await page.screenshot({ path: artifactPath('pane-tabs-preview.png') })

  // Re-order: drag the first tab past the last.
  // The drop slot is the whole pill, the tab's buttons included.
  const last = await cell(page, d).boundingBox()
  await drag(page, tab(page, a), { x: last!.x + last!.width - 4, y: last!.y + last!.height / 2 })
  await expect.poll(() => tabIds(strip(page))).toEqual([c, d, a])

  // Keyboard: Alt+ArrowLeft moves the focused tab back, Delete closes it.
  await tab(page, a).focus()
  await page.keyboard.press('Alt+ArrowLeft')
  await expect.poll(() => tabIds(strip(page))).toEqual([c, a, d])
  await tab(page, a).focus()
  await page.keyboard.press('Delete')
  await expect.poll(() => tabIds(strip(page))).toEqual([c, d])

  // Middle-click closes an inactive tab; the one left keeps the strip.
  await tab(page, c).click({ button: 'middle' })
  await expect.poll(() => tabIds(strip(page))).toEqual([d])
  await expect(pane(page, d)).toBeVisible()
  // Delete and Backspace on a tab close the tab; they must not also reach the delete-session shortcut.
  expect(dialogs).toEqual([])
  await context.close()
})

test('Rename in a tab\'s context menu opens the editor, keeps it open, and the new title survives a reload', async ({ browser }) => {
  const { context, page, ids: [a, b] } = await openWithChat(browser, { video: true })
  await openFromSidebar(page, b)
  await expect.poll(() => tabIds(strip(page))).toEqual([a, b])

  await tab(page, b).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const input = tab(page, b).getByLabel('Rename tab')
  await expect(input).toBeVisible()
  // The menu closing must not take focus back from the editor, or the blur cancels the edit at once.
  await page.waitForTimeout(500)
  await expect(input).toBeFocused()
  await page.screenshot({ path: artifactPath('pane-tabs-rename-editing.png') })

  await input.fill('Renamed from the tab menu')
  await page.keyboard.press('Enter')
  await expect(tab(page, b).locator('[data-pane-tab-title]')).toContainText('Renamed from the tab menu')
  await expect(page.locator(`[data-chat-session-row="${b}"]`).first()).toContainText('Renamed from the tab menu')

  await page.reload({ waitUntil: 'networkidle' })
  await expect(tab(page, b).locator('[data-pane-tab-title]')).toContainText('Renamed from the tab menu')
  await restoreTitle(page, b, '#2 - Delegation flow')
  await context.close()
})

test("Rename in the context menu of a tab in a pane that is not focused keeps the menu and the editor open", async ({ browser }) => {
  const { context, page, ids: [a, b, c] } = await openWithChat(browser, { video: true })
  await openFromSidebar(page, b)
  await tab(page, b).dblclick()
  await openFromSidebar(page, c)
  await tab(page, c).dblclick()
  await expect.poll(() => tabIds(strip(page))).toEqual([a, b, c])
  // Split: the chat dragged to the edge gets the focused pane, and the other pane remounts without focus.
  await drag(page, tab(page, c), await pointIn(pane(page, c), 0.94, 0.5))
  await expect(page.locator('[data-chat-grid-pane]')).toHaveCount(2)
  await expect.poll(() => tabIds(stripWith(page, a))).toEqual([a, b])

  // Right-clicking a tab there focuses its pane; the pane's composer must not take focus from the menu.
  await tab(page, b).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Tab menu' })
  await expect(menu).toBeVisible()
  await page.waitForTimeout(800)
  await expect(menu).toBeVisible()
  await expect(page.locator(`[data-chat-pane-session="${b}"]`)).toHaveAttribute('data-chat-pane-active', 'true')
  await page.screenshot({ path: artifactPath('pane-tabs-rename-menu-other-pane.png') })

  await page.getByRole('menuitem', { name: 'Rename' }).click()
  const input = tab(page, b).getByLabel('Rename tab')
  await expect(input).toBeVisible()
  await page.waitForTimeout(800)
  await expect(input).toBeFocused()
  await input.fill('Renamed in the other pane')
  await page.keyboard.press('Enter')
  await expect(tab(page, b).locator('[data-pane-tab-title]')).toContainText('Renamed in the other pane')

  await page.reload({ waitUntil: 'networkidle' })
  await expect(tab(page, b).locator('[data-pane-tab-title]')).toContainText('Renamed in the other pane')
  await restoreTitle(page, b, '#2 - Delegation flow')
  await context.close()
})

test("a tab dragged to a pane edge splits, joins another pane by a centre drop, and re-orders there", async ({ browser }) => {
  const { context, page, ids: [a, b, c] } = await openWithChat(browser, { video: true })
  await openFromSidebar(page, b)
  await tab(page, b).dblclick()
  await openFromSidebar(page, c)
  await tab(page, c).dblclick()
  await expect.poll(() => tabIds(strip(page))).toEqual([a, b, c])

  // Edge: drag tab c to the right edge of the pane -> a second pane.
  const only = pane(page, c)
  await drag(page, tab(page, c), await pointIn(only, 0.94, 0.5))
  await expect(page.locator('[data-chat-grid-pane]')).toHaveCount(2)
  await expect(page.getByTestId('chat-grid')).toHaveAttribute('data-split-layout', 'arranged')
  await expect.poll(() => tabIds(stripWith(page, a))).toEqual([a, b])
  await expect(pane(page, c)).toBeVisible()
  await page.screenshot({ path: artifactPath('pane-tabs-split.png') })

  // Centre: drag tab b from the left pane onto the middle of the right pane -> joins its group.
  await drag(page, tab(page, b), await pointIn(pane(page, c), 0.5, 0.55))
  await expect(page.locator('[data-chat-grid-pane]')).toHaveCount(2)
  await expect.poll(() => tabIds(stripWith(page, c))).toEqual([c, b])

  // Strip: drag tab b ahead of c inside the right pane's strip.
  const head = await tab(stripWith(page, c), c).boundingBox()
  await drag(page, tab(stripWith(page, c), b), { x: head!.x + 4, y: head!.y + head!.height / 2 })
  await expect.poll(() => tabIds(stripWith(page, c))).toEqual([b, c])
  await context.close()
})

test('a page tab drags like a chat tab: it splits out from the strip, joins a pane, re-orders among pages, and survives a reload', async ({ browser }) => {
  const { context, page, ids: [a] } = await openWithChat(browser, { video: true })
  const rail = (label: string) => page.locator('nav[aria-label="Primary"]').getByRole('link', { name: label, exact: true })
  const LIMITS = 'app:limits'
  const CRON = 'app:cron'
  await rail('Engines').click()
  await rail('Cron').click()
  await expect.poll(() => tabIds(strip(page))).toEqual([LIMITS, CRON, a])
  await expect(cell(page, CRON)).toHaveAttribute('draggable', 'true')
  await expect(tab(page, CRON)).toHaveAttribute('aria-selected', 'true')
  // The page's own render settles before a press on its tab: a strip replaced mid-press loses the drag.
  await page.waitForTimeout(600)

  // Edge: the Cron page tab dragged to the right edge of the grid becomes a pane of its own.
  await drag(page, tab(page, CRON), await pointIn(page.getByTestId('chat-grid'), 0.94, 0.5))
  await expect(page.locator('[data-chat-grid-pane]')).toHaveCount(2)
  await expect.poll(() => tabIds(stripWith(page, CRON))).toEqual([CRON])
  await expect.poll(() => tabIds(stripWith(page, a))).toEqual([LIMITS, a])
  await page.screenshot({ path: artifactPath('page-tab-split.png') })

  // A lone page tab is a handle too: Limits dragged onto the middle of the Cron pane joins its strip.
  const cronPane = page.locator('[data-chat-grid-pane]').filter({ has: page.locator(`[data-pane-tab-id="${CRON}"]`) })
  await drag(page, tab(page, LIMITS), await pointIn(cronPane, 0.5, 0.55))
  await expect.poll(() => tabIds(stripWith(page, CRON))).toEqual([CRON, LIMITS])

  // Within the strip: Limits dragged ahead of Cron.
  const head = await tab(stripWith(page, CRON), CRON).boundingBox()
  await drag(page, tab(stripWith(page, CRON), LIMITS), { x: head!.x + 4, y: head!.y + head!.height / 2 })
  await expect.poll(() => tabIds(stripWith(page, CRON))).toEqual([LIMITS, CRON])

  await page.reload({ waitUntil: 'networkidle' })
  await expect(page.locator('[data-chat-grid-pane]')).toHaveCount(2)
  await expect.poll(() => tabIds(stripWith(page, CRON))).toEqual([LIMITS, CRON])
  await context.close()
})

test('tabs, their order and the preview mark survive a reload', async ({ browser }) => {
  const { context, page, ids: [a, b, c] } = await openWithChat(browser, {})
  await openFromSidebar(page, b)
  await tab(page, b).dblclick()
  await openFromSidebar(page, c)
  await expect.poll(() => tabIds(strip(page))).toEqual([a, b, c])

  await page.reload({ waitUntil: 'networkidle' })
  await expect(strip(page)).toHaveCount(1)
  await expect.poll(() => tabIds(strip(page))).toEqual([a, b, c])
  await expect(cell(page, c)).toHaveAttribute('data-preview', 'true')
  await expect(cell(page, b)).not.toHaveAttribute('data-preview', 'true')
  await context.close()
})

/** Close Tab has no key on the web, where the browser keeps Ctrl/Cmd+W for its own tab: it is run from the command list. */
async function closeShownTab(page: Page): Promise<void> {
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.type('Close Tab')
  await expect(page.getByRole('option', { selected: true })).toContainText('Close Tab')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('the tab shortcuts act on the strip beside them', async ({ browser }) => {
  const { context, page, ids: [a, b, c], dialogs } = await openWithChat(browser, {})
  await openFromSidebar(page, b)
  await tab(page, b).dblclick()
  await openFromSidebar(page, c)
  await tab(page, c).dblclick()
  await expect.poll(() => tabIds(strip(page))).toEqual([a, b, c])
  await page.locator('body').click({ position: { x: 5, y: 5 } })

  // Cmd+Opt+N (Ctrl+Alt+N off a Mac) picks the Nth tab of the focused group's strip.
  await page.keyboard.press('ControlOrMeta+Alt+2')
  await expect(tab(page, b)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ControlOrMeta+Alt+1')
  await expect(tab(page, a)).toHaveAttribute('aria-selected', 'true')

  // Cmd+Shift+] / [ cycle through them, wrapping.
  await page.keyboard.press('ControlOrMeta+Shift+]')
  await expect(tab(page, b)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ControlOrMeta+Shift+[')
  await page.keyboard.press('ControlOrMeta+Shift+[')
  await expect(tab(page, c)).toHaveAttribute('aria-selected', 'true')

  // Close Tab closes the shown tab and the pane shows a neighbour.
  await closeShownTab(page)
  await expect.poll(() => tabIds(strip(page))).toHaveLength(2)
  await expect(tab(page, c)).toHaveCount(0)

  // A close straight after a switch closes the tab switched to, not the one it left.
  await page.keyboard.press('ControlOrMeta+Alt+1')
  await expect(tab(page, a)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ControlOrMeta+Shift+]')
  await expect(tab(page, b)).toHaveAttribute('aria-selected', 'true')
  await closeShownTab(page)
  await expect(tab(page, b)).toHaveCount(0)
  await expect(pane(page, a)).toBeVisible()
  expect(dialogs).toEqual([])
  await context.close()
})

for (const theme of ['light', 'dark'] as const) {
  test(`the active tab stands out from the title bar in the ${theme} theme`, async ({ browser }) => {
    const { context, page, ids: [, b] } = await openWithChat(browser, { theme })
    await openFromSidebar(page, b)
    await tab(page, b).dblclick()
    await expect(tab(page, b)).toHaveAttribute('aria-selected', 'true')

    const fills = await page.evaluate(() => {
      const active = document.querySelector<HTMLElement>('[data-pane-tab-id][aria-selected="true"]')!
      const idle = document.querySelector<HTMLElement>('[data-pane-tab-id][aria-selected="false"]')!
      const bar = document.querySelector<HTMLElement>('[data-testid="chat-pane-title-bar"]')!
      const fill = (node: HTMLElement) => getComputedStyle(node).backgroundColor
      // A tab's fill is its pill's, which holds the tab and its buttons.
      const pill = (node: HTMLElement) => node.closest<HTMLElement>('[data-pane-tab-cell]')!
      return { active: fill(pill(active)), idle: fill(pill(idle)), bar: fill(bar) }
    })
    // The shown tab is filled where the resting ones are not, so it reads as selected.
    expect(fills.active).not.toBe(fills.idle)
    expect(fills.active).not.toBe(fills.bar)
    await page.screenshot({ path: artifactPath(`pane-tabs-${theme}.png`) })
    await context.close()
  })
}

test('browsing the sidebar replaces the preview chat instead of adding a tab', async ({ browser }) => {
  const { context, page } = await openGridPage(browser, { clearWorkingSet: true, reducedMotion: true })
  const [a, b] = await seededSessionIds(page)

  // A bare visit opens the newest chat by itself; that chat is a preview, so choosing another
  // replaces it and the strip keeps its one tab.
  await openFromSidebar(page, a)
  await openFromSidebar(page, b)
  await expect.poll(() => tabIds(strip(page))).toEqual([b])
  await expect(page.locator('[data-chat-grid-pane]')).toHaveCount(1)
  await context.close()
})
