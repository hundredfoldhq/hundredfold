import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { artifactPath, DESKTOP } from '../chat-grid-drop/chat-grid-drop.context'
import { gatewayToken, seededSessionIds } from '../chat-grid-drop/chat-grid-drop.helpers'

/**
 * A menu opened again while it is still closing takes the keyboard as it does the first time. Run against a throwaway
 * sandbox by scripts/verify-tabs.sh, in any engine (HUNDREDFOLD_VERIFY_BROWSER).
 */

const surfaces = (page: Page) => page.locator('[data-menu-surface]')
const closing = (page: Page) => page.locator('[data-menu-surface][data-exiting]')
/** Every kind of item: plain, radio and checkbox. */
const itemsOf = (menu: Locator) => menu.locator('[role^="menuitem"]')

/** A page on `path` whose closing menus stay on screen long enough that the next press always finds one still there. */
async function open(browser: Browser, path: (page: Page) => Promise<string>): Promise<Page> {
  const context = await browser.newContext({
    viewport: DESKTOP,
    screen: DESKTOP,
    extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` },
  })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  await page.goto(await path(page), { waitUntil: 'networkidle' })
  await page.addStyleTag({ content: '[data-menu-surface][data-exiting] { animation-duration: 2s !important; }' })
  return page
}

/** One pane holding one seeded chat as its tab, so the header has the same menu whatever ran before. */
async function openChat(browser: Browser): Promise<Page> {
  const page = await open(browser, async (page) => {
    const chat = (await seededSessionIds(page))[0]!
    await page.context().addInitScript((chat) => {
      localStorage.setItem('hundredfold-chat-split-layout', JSON.stringify({
        version: 2, auto: false, focusedGroupId: 'g1', focusHistory: [chat], pinned: [], nextId: 2, tabState: {},
        root: { type: 'group', id: 'g1', tabs: [chat], activeTab: chat },
      }))
    }, chat)
    return `/?session=${chat}`
  })
  // The composer takes the keyboard once the chat has drawn: before that it would take it back from a menu button.
  await expect(page.getByRole('textbox', { name: /message/i })).toBeFocused()
  return page
}

/** The menu button in the chat's header. */
const chatMenuButton = (page: Page) => page.getByRole('button', { name: /^Actions for / })

/** The arrow keys move through the menu, Escape closes it, and the menu is gone. */
async function worksByKeys(page: Page, menu: Locator) {
  const items = itemsOf(menu)
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(items.nth(0)).toBeFocused()
  await page.keyboard.press('Escape')
}

test('a dropdown menu opened again from the keyboard while it closes has its first item focused', async ({ browser }) => {
  const page = await openChat(browser)
  const more = chatMenuButton(page)
  const menu = surfaces(page)
  const first = itemsOf(menu).first()

  await more.focus()
  await page.keyboard.press('Enter')
  await expect(first).toBeFocused()

  for (const key of ['Enter', 'ArrowDown', ' ']) {
    await page.keyboard.press('Escape')
    await expect(more).toBeFocused()
    await expect(closing(page)).toHaveCount(1)

    await page.keyboard.press(key)

    await expect(first, `reopened with ${JSON.stringify(key)}`).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(itemsOf(menu).nth(1)).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(first).toBeFocused()
  }

  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(more).toBeFocused()
  await page.context().close()
})

test('a dropdown menu opened again by the mouse while it closes has its list focused', async ({ browser }) => {
  const page = await openChat(browser)
  const more = chatMenuButton(page)
  const menu = surfaces(page)

  await more.click()
  await expect(menu.getByRole('menu')).toBeFocused()

  // Closed by the trigger and by Escape, each followed at once by a press on the trigger.
  for (const close of [() => more.click(), () => page.keyboard.press('Escape')]) {
    await close()
    await expect(closing(page)).toHaveCount(1)

    await more.click()

    await expect(menu.getByRole('menu')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(itemsOf(menu).first()).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(itemsOf(menu).nth(1)).toBeFocused()
  }

  await page.screenshot({ path: artifactPath('menu-reopened-by-mouse.png') })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(more).toBeFocused()
  await page.context().close()
})

test('a context menu opened again while it closes takes the keyboard, by keys and by mouse', async ({ browser }) => {
  const page = await openChat(browser)
  const tab = page.locator('[data-pane-tab-id]').first()
  const menu = surfaces(page)
  const first = itemsOf(menu).first()

  await tab.focus()
  await page.keyboard.press('Shift+F10')
  await expect(first).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(tab).toBeFocused()
  await expect(closing(page)).toHaveCount(1)
  await page.keyboard.press('Shift+F10')
  await expect(first).toBeFocused()
  await worksByKeys(page, menu)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(tab).toBeFocused()

  const box = (await tab.boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.click(at.x, at.y, { button: 'right' })
  await expect(menu.getByRole('menu')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(closing(page)).toHaveCount(1)
  await page.mouse.click(at.x + 10, at.y, { button: 'right' })

  await expect(menu.getByRole('menu')).toBeFocused()
  // The menu is where the second press was.
  await expect.poll(async () => Math.abs((await menu.boundingBox())!.x - (at.x + 10))).toBeLessThan(3)
  await page.keyboard.press('ArrowDown')
  await expect(first).toBeFocused()
  await worksByKeys(page, menu)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await page.context().close()
})

test('a submenu with a search field opened again from the keyboard while it closes has the field focused', async ({ browser }) => {
  const page = await open(browser, async (page) => {
    const created = await page.request.post('/api/work-items', { data: { title: 'Reopen a menu with a search field', autoStart: false } })
    expect(created.ok()).toBe(true)
    return '/todos'
  })
  const card = page.getByRole('button', { name: /Reopen a menu with a search field/ }).first()
  const entry = page.getByTestId('assign-employee')
  const search = page.getByRole('searchbox', { name: 'Search agents' })
  const focusedRow = surfaces(page).last().locator('[role^="menuitem"][data-focused]')

  await card.focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menuitem').first()).toBeFocused()
  await entry.focus()
  await page.keyboard.press('ArrowRight')
  await expect(search).toBeFocused()

  await page.keyboard.press('ArrowLeft')
  await expect(entry).toBeFocused()
  await expect(closing(page)).toHaveCount(1)
  await page.keyboard.press('ArrowRight')

  await expect(search).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(focusedRow).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(card).toBeFocused()
  await page.context().close()
})
