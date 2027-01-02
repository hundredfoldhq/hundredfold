import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { artifactPath } from '../chat-grid-drop/chat-grid-drop.context'
import { gatewayToken, seededSessionIds } from '../chat-grid-drop/chat-grid-drop.helpers'

/**
 * Phone screens (specs/025-phone-screens): at phone width the dashboard is a stack of screens with no tabs. Run
 * against a throwaway sandbox by `HUNDREDFOLD_VERIFY_CONFIG=playwright.phone.config.ts scripts/verify-tabs.sh`.
 */

const PHONE = { width: 390, height: 640 }
/** Everything the desktop's tabs are kept under. A phone visit leaves all of it as it was. */
const TAB_KEYS = ['hundredfold-chat-split-layout', 'hundredfold-chat-tabs', 'hundredfold-workspace-empty', 'hundredfold-tab-unread']

const address = (page: Page) => page.evaluate(() => `${location.pathname}${location.search}`)
const depth = (page: Page) => page.evaluate(() => (history.state as { idx?: number } | null)?.idx ?? 0)
/** The screen in front: every other one is inert. */
const front = (page: Page) => page.locator('[data-screen]:not([inert])')
const backControl = (page: Page) => front(page).getByRole('button', { name: /^Back to / })
const bar = (page: Page) => front(page).getByRole('navigation', { name: 'Primary' })
const barLink = (page: Page, label: string) => bar(page).getByRole('link', { name: label, exact: true })
/** A row of the chat list, by its title as the list shows it. */
const chatRow = (page: Page, title: RegExp) => front(page).locator('[data-chat-list-scroll]').getByRole('button', { name: title }).first()
const storedTabs = (page: Page) => page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), TAB_KEYS)

/** Nothing is sliding. */
async function settled(page: Page) {
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('[data-screen]')].every((layer) => !layer.style.transform))
}

async function openPhone(browser: Browser, path = '/'): Promise<{ context: BrowserContext; page: Page; chats: string[] }> {
  const context = await browser.newContext({
    viewport: PHONE,
    screen: PHONE,
    isMobile: true,
    hasTouch: true,
    extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` },
    recordVideo: { dir: artifactPath('videos'), size: PHONE },
  })
  await context.addInitScript(() => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    if (sessionStorage.getItem('phone-e2e-seeded')) return
    sessionStorage.setItem('phone-e2e-seeded', '1')
    // A desktop's layout, for the phone to leave alone.
    localStorage.setItem('hundredfold-chat-split-layout', JSON.stringify({
      version: 2, auto: false, focusedGroupId: 'g1', focusHistory: [], pinned: [], nextId: 3, tabState: {},
      root: { type: 'group', id: 'g1', tabs: ['app:settings'], activeTab: 'app:settings' },
    }))
  })
  const page = await context.newPage()
  const chats = await seededSessionIds(page)
  await page.goto(path)
  await expect(front(page)).toBeVisible()
  return { context, page, chats }
}

/** A finger dragged from the left edge to `share` of the width, then lifted there. */
async function swipe(page: Page, share: number, during?: () => Promise<void>) {
  const to = Math.round(PHONE.width * share)
  const xs = Array.from({ length: 12 }, (_, step) => 6 + ((to - 6) * (step + 1)) / 12)
  const chromium = page.context().browser()!.browserType().name() === 'chromium'
  const cdp = chromium ? await page.context().newCDPSession(page) : null
  const send = async (type: 'down' | 'move' | 'up', x: number) => {
    if (cdp) {
      const event = type === 'down' ? 'touchStart' : type === 'move' ? 'touchMove' : 'touchEnd'
      await cdp.send('Input.dispatchTouchEvent', { type: event, touchPoints: type === 'up' ? [] : [{ x, y: 320 }] })
    } else {
      // Only Chromium takes a real finger from Playwright: elsewhere the page's own pointer events are sent.
      await page.evaluate(([name, at]) => window.dispatchEvent(new PointerEvent(name as string, { clientX: at as number, clientY: 320, isPrimary: true })), [`pointer${type}`, x])
    }
  }
  await send('down', 6)
  for (const x of xs) {
    await send('move', x)
    await page.waitForTimeout(20)
  }
  await during?.()
  // Held still before the lift, so that distance decides and not speed.
  await page.waitForTimeout(200)
  await send('up', to)
  await cdp?.detach()
}

/** Scrolls a transcript as a reader does: the wheel says a hand is on it, which mobile WebKit cannot be made to turn. */
async function scrollAsReader(thread: Locator, top: number) {
  await thread.evaluate((node, to) => {
    node.dispatchEvent(new WheelEvent('wheel', { deltaY: to - node.scrollTop, bubbles: true }))
    node.scrollTop = to
  }, top)
  await expect.poll(() => thread.evaluate((node) => node.scrollTop)).toBe(top)
}

const transformOfFront = (page: Page) => front(page).evaluate((layer) => (layer as HTMLElement).style.transform)

test('a push, a swipe that follows the finger, one let go early, and a list and a chat left at their scroll', async ({ browser }) => {
  const { context, page } = await openPhone(browser)
  // A transcript long enough to scroll, of messages short enough that none is folded away.
  const text = (round: number) => Array.from({ length: 8 }, (_, line) => `Line ${line + 1} of a long message, round ${round}.`).join('\n')
  const created = await page.request.post('/api/sessions', { data: { prompt: text(1) } })
  expect(created.ok()).toBe(true)
  const { id } = await created.json() as { id: string }
  const messages = async () => ((await (await page.request.get(`/api/sessions/${id}`)).json()) as { messages: Array<{ role: string }> }).messages
  for (let round = 2; round <= 8; round += 1) {
    expect((await page.request.post(`/api/sessions/${id}/message`, { data: { message: text(round) } })).ok()).toBe(true)
    await expect.poll(async () => (await messages()).filter((message) => message.role === 'user').length).toBe(round)
  }
  await page.reload()
  await expect(chatRow(page, /of a long message/)).toBeVisible()
  await expect(bar(page)).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Open tabs' })).toHaveCount(0)

  const list = front(page).locator('[data-chat-list-scroll]')
  await list.evaluate((node) => { node.scrollTop = 40 })
  const listAt = await list.evaluate((node) => node.scrollTop)
  await chatRow(page, /of a long message/).click()
  await settled(page)
  await expect(front(page).locator('[data-chat-pane-session]')).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
  expect(await depth(page)).toBe(1)

  const thread = front(page).locator('.chat-messages-scroll')
  await expect(thread).toContainText('round 8')
  // Up to the top and part of the way back: a place that is neither end.
  await scrollAsReader(thread, 0)
  await scrollAsReader(thread, 900)
  expect(await thread.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(200)
  const threadAt = 900

  // Let go early: the screen followed the finger, and stays.
  let followed = ''
  await swipe(page, 0.2, async () => { followed = await transformOfFront(page) })
  expect(followed).toContain('translate3d')
  await settled(page)
  expect(await depth(page)).toBe(1)
  expect(await thread.evaluate((node) => node.scrollTop)).toBe(threadAt)
  await page.screenshot({ path: artifactPath('phone-01-chat.png') })

  await swipe(page, 0.85, async () => { await page.screenshot({ path: artifactPath('phone-02-mid-swipe.png') }) })
  await expect.poll(() => depth(page)).toBe(0)
  await settled(page)
  // Within a pixel: WebKit rounds a kept offset to the device's.
  expect(Math.abs(await list.evaluate((node) => node.scrollTop) - listAt)).toBeLessThanOrEqual(1)

  await chatRow(page, /of a long message/).click()
  await settled(page)
  await expect.poll(() => front(page).locator('.chat-messages-scroll').evaluate((node) => node.scrollTop)).toBe(threadAt)
  await context.close()
})

test('the history is as deep as the stack, through a Todo and between two chats, and the tabs are untouched', async ({ browser }) => {
  const { context, page } = await openPhone(browser)
  const todo = await page.request.post('/api/work-items', { data: { title: 'Check the phone journey' } })
  expect(todo.ok()).toBe(true)
  const before = await storedTabs(page)

  await chatRow(page, /Release notes/).click()
  await settled(page)
  await backControl(page).click()
  await expect.poll(() => depth(page)).toBe(0)

  await barLink(page, 'Todos').click()
  await expect.poll(() => address(page)).toBe('/todos')
  // The bar swaps the bottom screen: no entry.
  expect(await depth(page)).toBe(0)
  await front(page).getByText('Check the phone journey').locator('visible=true').first().click()
  await expect.poll(() => depth(page)).toBe(1)
  await settled(page)
  await page.screenshot({ path: artifactPath('phone-03-todo.png') })
  await front(page).getByTestId('task-crumb-back').click()
  await expect.poll(() => depth(page)).toBe(0)

  await barLink(page, 'Chat').click()
  await chatRow(page, /Release notes/).click()
  await settled(page)
  await page.evaluate(() => history.back())
  await expect.poll(() => depth(page)).toBe(0)
  await chatRow(page, /Incident review/).click()
  await settled(page)
  expect(await depth(page)).toBe(1)
  await backControl(page).click()
  await expect.poll(() => depth(page)).toBe(0)

  expect(await storedTabs(page)).toEqual(before)
  await context.close()
})

test('More rows push their screens, and a pushed page has one back control', async ({ browser }) => {
  const { context, page } = await openPhone(browser)
  for (const [label, path] of [['Cron', '/cron'], ['Settings', '/settings'], ['Consoles', '/']] as const) {
    await barLink(page, 'More').click()
    const sheet = page.getByRole('dialog', { name: 'More' })
    await sheet.getByRole('link', { name: label, exact: true }).click()
    await expect(sheet).toBeHidden()
    await settled(page)
    await expect.poll(() => address(page)).toBe(path)
    await expect(backControl(page)).toHaveCount(1)
    expect(await depth(page)).toBe(1)
    await page.screenshot({ path: artifactPath(`phone-04-${label.toLowerCase()}.png`) })
    await backControl(page).click()
    await expect.poll(() => depth(page)).toBe(0)
    await settled(page)
  }
  await context.close()
})

test('a new chat keeps its composer through the first message', async ({ browser }) => {
  const { context, page } = await openPhone(browser)
  await front(page).getByRole('button', { name: 'New chat' }).locator('visible=true').first().click()
  await settled(page)
  const composer = front(page).locator('[data-chat-textarea]')
  await composer.fill('A message from the phone')
  await composer.evaluate((node) => { (node as HTMLElement).dataset.journey = 'same' })
  await front(page).getByRole('button', { name: /^Send/ }).first().click()
  await expect.poll(() => address(page)).toMatch(/^\/\?session=/)
  await expect(composer).toHaveAttribute('data-journey', 'same')
  expect(await depth(page)).toBe(1)
  await context.close()
})

test('a link opened cold has the screens it would have been reached through under it', async ({ browser }) => {
  const first = await openPhone(browser)
  const [chat] = first.chats
  const created = await first.page.request.post('/api/work-items', { data: { title: 'Opened cold' } })
  const todo = String((await created.json() as { id?: string; workItem?: { id: string } }).workItem?.id)
  await first.context.close()
  for (const [path, under] of [[`/?session=${chat}`, ['/']], [`/todos/${todo}`, ['/todos']], ['/settings/appearance', ['/settings', '/']]] as const) {
    const { context, page } = await openPhone(browser, path)
    await expect.poll(() => depth(page)).toBe(under.length)
    for (const parent of under) {
      await page.goBack()
      await expect.poll(() => address(page)).toBe(parent)
    }
    await context.close()
  }
})

test('Android Back closes a sheet, then goes back a screen, then leaves it to the app', async ({ browser }) => {
  const { context, page } = await openPhone(browser)
  await chatRow(page, /Release notes/).click()
  await settled(page)
  const back = () => page.evaluate(() => {
    const android = window as unknown as { __HUNDREDFOLD_BACK__: { start: (edge: string) => boolean; commit: () => boolean } }
    const sliding = android.__HUNDREDFOLD_BACK__.start('left')
    return { sliding, taken: android.__HUNDREDFOLD_BACK__.commit() }
  })
  await front(page).getByRole('button', { name: 'More options' }).click()
  await expect(page.getByRole('menu')).toBeVisible()
  expect(await back()).toEqual({ sliding: false, taken: true })
  await expect(page.getByRole('menu')).toBeHidden()
  expect(await depth(page)).toBe(1)

  expect(await back()).toEqual({ sliding: true, taken: true })
  await expect.poll(() => depth(page)).toBe(0)
  await settled(page)
  expect(await back()).toEqual({ sliding: false, taken: false })
  await context.close()
})

test('Todos pressed while the chat list is still loading stays on the board', async ({ browser }) => {
  const { context, page } = await openPhone(browser)
  await context.route('**/api/sessions**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    await route.continue()
  })
  await page.reload()
  await barLink(page, 'Todos').click()
  await expect.poll(() => address(page)).toBe('/todos')
  await page.waitForTimeout(3_500)
  expect(await address(page)).toBe('/todos')
  await expect(front(page)).toHaveAttribute('data-screen', 'todos:')
  await context.close()
})
