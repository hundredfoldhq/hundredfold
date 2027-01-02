import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { artifactPath, DESKTOP } from '../chat-grid-drop/chat-grid-drop.context'
import { gatewayToken, seededSessionIds } from '../chat-grid-drop/chat-grid-drop.helpers'

/**
 * One tab system (spec 014, U2): every destination is a tab of one workspace, and moving between sections never
 * swaps or resets the open tabs (SC-002). Run against a throwaway sandbox by scripts/verify-tabs.sh.
 */

const LAYOUT_KEY = 'hundredfold-chat-split-layout'

interface StoredGroup { type: 'group'; id: string; tabs: string[]; activeTab: string }
interface StoredLayout { version: number; root: unknown; focusedGroupId: string | null; tabState?: Record<string, unknown> }

/** The rail's page items, as the rail labels them, with the tab and the address each opens. */
const RAIL_PAGES = [
  { label: 'Todos', tab: 'todos:', address: '/todos' },
  { label: 'Organization', tab: 'app:org', address: '/org' },
  { label: 'Cron', tab: 'app:cron', address: '/cron' },
  { label: 'Engines', tab: 'app:limits', address: '/limits' },
  { label: 'Auto-Dispatch', tab: 'app:auto-dispatch', address: '/auto-dispatch' },
  { label: 'Hooks', tab: 'app:hooks', address: '/hooks' },
  { label: 'Activity', tab: 'app:logs', address: '/logs' },
  { label: 'Skills', tab: 'app:skills', address: '/skills' },
  { label: 'Settings', tab: 'app:settings', address: '/settings' },
]

function groupsOf(node: unknown): StoredGroup[] {
  const value = node as { type?: string; children?: unknown[] } | null
  if (!value) return []
  return value.type === 'group' ? [value as StoredGroup] : (value.children ?? []).flatMap(groupsOf)
}

async function storedLayout(page: Page): Promise<StoredLayout> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), LAYOUT_KEY) as Promise<StoredLayout>
}

function focused(layout: StoredLayout): StoredGroup {
  return groupsOf(layout.root).find((group) => group.id === layout.focusedGroupId)!
}

const address = (page: Page) => page.evaluate(() => `${location.pathname}${location.search}`)
const rail = (page: Page, label: string) => page.locator('nav[aria-label="Primary"]').getByRole('link', { name: label, exact: true })

/** The first pane's tabs (from the seeded chats, the first first), the second pane's, its share of the width, and the
 *  window's size; by default one chat each, half of a desktop. */
interface PaneOptions { first?: (chats: string[]) => string[]; second?: (chat: string) => string[]; share?: number; viewport?: { width: number; height: number } }

/** A context on the sandbox with two panes side by side, the first (a chat) focused, before the app's first script runs. */
async function openTwoPanes(browser: Browser, options: PaneOptions = {}): Promise<{ context: BrowserContext; page: Page; chats: [string, string] }> {
  const viewport = options.viewport ?? DESKTOP
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` },
    recordVideo: { dir: artifactPath('videos'), size: viewport },
  })
  const probe = await context.newPage()
  await probe.goto('/', { waitUntil: 'networkidle' })
  const seeded = await seededSessionIds(probe)
  const [a, b] = seeded
  await probe.close()
  const first = options.first?.(seeded) ?? [a!]
  const second = options.second?.(b!) ?? [b!]
  const share = options.share ?? 0.5
  await context.addInitScript(({ key, a, first, second, share }: { key: string; a: string; first: string[]; second: string[]; share: number }) => {
    if (sessionStorage.getItem('tabs-e2e-seeded')) return
    sessionStorage.setItem('tabs-e2e-seeded', '1')
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.setItem('hundredfold-chat-list-open', 'true')
    // The probe's visit stored a working set of its own; a layout that disagrees with it is rebuilt from it.
    localStorage.removeItem('hundredfold-chat-working-set')
    localStorage.setItem(key, JSON.stringify({
      version: 2,
      auto: false,
      focusedGroupId: 'g1',
      focusHistory: [second[0], a],
      pinned: [],
      nextId: 3,
      tabState: {},
      root: {
        type: 'split', id: 's1', direction: 'row', sizes: [1 - share, share],
        children: [{ type: 'group', id: 'g1', tabs: first, activeTab: a }, { type: 'group', id: 'g2', tabs: second, activeTab: second[0] }],
      },
    }))
  }, { key: LAYOUT_KEY, a: a!, first, second, share })
  const page = await context.newPage()
  await page.goto(`/?session=${a}`, { waitUntil: 'networkidle' })
  await expect(page.locator(`[data-chat-pane-session="${a}"]`)).toBeVisible()
  if (!options.second) await expect(page.locator(`[data-chat-pane-session="${b}"]`)).toBeVisible()
  return { context, page, chats: [a!, b!] }
}

test('a walk across every rail destination leaves every open tab where it was (SC-002)', async ({ browser }) => {
  const { context, page, chats: [a, b] } = await openTwoPanes(browser)
  await page.screenshot({ path: artifactPath('01-two-chats.png') })

  for (const [index, destination] of RAIL_PAGES.entries()) {
    await rail(page, destination.label).click()
    await expect.poll(() => address(page)).toBe(destination.address)
    await expect.poll(async () => focused(await storedLayout(page)).activeTab).toBe(destination.tab)

    const layout = await storedLayout(page)
    const groups = groupsOf(layout.root)
    // The other pane is untouched; the focused pane still holds its chat, with the pages opened so far beside it.
    expect(groups.map((group) => group.id)).toEqual(['g1', 'g2'])
    expect(groups[1]!.tabs).toEqual([b])
    expect(focused(layout).id).toBe('g1')
    expect([...focused(layout).tabs].sort()).toEqual([a, ...RAIL_PAGES.slice(0, index + 1).map((page) => page.tab)].sort())
    await expect(page.locator(`[data-chat-pane-session="${b}"]`)).toBeVisible()
    // A page draws inside its tab once its code has loaded: the tab body is not left blank.
    if (destination.tab.startsWith('app:')) {
      await expect(page.locator('[data-page-in-tab]:visible')).toHaveCount(1)
      await expect.poll(() => page.locator('[data-page-in-tab]:visible').innerText(), { timeout: 15_000 }).not.toBe('')
    }
    if (['Todos', 'Cron', 'Settings'].includes(destination.label)) {
      await page.screenshot({ path: artifactPath(`02-${destination.label.toLowerCase()}-tab.png`) })
    }
  }

  // Picking Chats changes only the sidebar.
  const before = await storedLayout(page)
  await rail(page, 'Chat').click()
  await expect(rail(page, 'Chat')).toHaveAttribute('aria-current', 'page')
  expect(await address(page)).toBe('/settings')
  expect(groupsOf((await storedLayout(page)).root)).toEqual(groupsOf(before.root))
  await page.screenshot({ path: artifactPath('03-chats-section.png') })
  await context.close()
})

test('a reload restores the layout and the tab in front', async ({ browser }) => {
  const { context, page } = await openTwoPanes(browser)
  await rail(page, 'Settings').click()
  await page.locator('nav[aria-label="Settings sections"]').getByRole('link', { name: 'Engines' }).click()
  await expect.poll(() => address(page)).toBe('/settings/engines')
  const before = await storedLayout(page)

  await page.reload({ waitUntil: 'networkidle' })

  await expect.poll(() => address(page)).toBe('/settings/engines')
  const after = await storedLayout(page)
  expect(groupsOf(after.root)).toEqual(groupsOf(before.root))
  expect(after.tabState?.['app:settings']).toEqual({ section: 'engines' })
  await expect(page.locator('[data-settings-section="engines"]')).toBeVisible()
  await page.screenshot({ path: artifactPath('04-settings-after-reload.png') })
  await context.close()
})

test('Back and Forward move focus between tabs, re-opening a closed one', async ({ browser }) => {
  const { context, page, chats: [a] } = await openTwoPanes(browser)
  await rail(page, 'Cron').click()
  await expect.poll(() => address(page)).toBe('/cron')
  await rail(page, 'Hooks').click()
  await expect.poll(() => address(page)).toBe('/hooks')

  await page.goBack()
  await expect.poll(async () => focused(await storedLayout(page)).activeTab).toBe('app:cron')
  await page.goForward()
  await expect.poll(async () => focused(await storedLayout(page)).activeTab).toBe('app:hooks')

  // Cron, focused before Hooks, is closed; Back names it again, so it opens again (spec, story 3 scenario 4).
  // Its close button sits beside the tab, in the tab's pill: a pointer shortcut, hidden from assistive tech.
  const cronTab = page.locator('[data-pane-tab-cell="app:cron"]')
  await cronTab.hover()
  await cronTab.locator('button[aria-label^="Close tab"]').click()
  await expect.poll(async () => groupsOf((await storedLayout(page)).root).flatMap((group) => group.tabs)).not.toContain('app:cron')
  await expect.poll(() => address(page)).toBe('/hooks')
  await page.goBack()
  await expect.poll(async () => focused(await storedLayout(page)).activeTab).toBe('app:cron')
  await expect.poll(() => address(page)).toBe('/cron')
  expect(focused(await storedLayout(page)).tabs).toContain(a)
  await context.close()
})

test('the arrow keys walk the strip across chats and the keyboard stays on the strip', async ({ browser }) => {
  const { context, page, chats: [a] } = await openTwoPanes(browser, { first: (chats) => [chats[0]!, chats[2]!, chats[3]!] })
  const order = focused(await storedLayout(page)).tabs
  const strip = page.locator('[data-pane-tab-group="g1"]')
  const tab = (id: string) => strip.locator(`[data-pane-tab-id="${id}"]`)
  const focusedTab = () => page.evaluate(() => document.activeElement?.getAttribute('data-pane-tab-id') ?? document.activeElement?.tagName ?? null)
  // The composer takes focus a frame after a chat shows; give it every chance before reading where focus is.
  const settled = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

  await tab(a).focus()
  for (const next of order.slice(1)) {
    await page.keyboard.press('ArrowRight')
    await expect(page.locator(`[data-chat-pane-session="${next}"]`)).toBeVisible()
    await settled()
    await expect.poll(focusedTab).toBe(next)
    await expect(tab(next)).toHaveAttribute('aria-selected', 'true')
  }
  // From the last tab the arrow wraps to the first.
  await page.keyboard.press('ArrowRight')
  await expect(page.locator(`[data-chat-pane-session="${order[0]}"]`)).toBeVisible()
  await settled()
  await expect.poll(focusedTab).toBe(order[0])

  await context.close()
})

/**
 * Where focus is, as something stable to compare across renders: the strip replaced by an arrow is a new element, so
 * identity will not do. `before` is whether it sits before the strip's tab list in document order.
 */
async function focusDescriptor(page: Page, group: string) {
  return page.evaluate((groupId) => {
    const active = document.activeElement
    const list = document.querySelector(`[data-pane-tab-group="${groupId}"]`)
    if (!active || !list) return { where: 'none', before: false, inList: false, inComposer: false }
    const label = active.getAttribute('aria-label') ?? active.getAttribute('data-testid') ?? active.getAttribute('data-pane-tab-id') ?? (active.textContent ?? '').trim().slice(0, 24)
    return {
      where: `${active.tagName.toLowerCase()}:${label}`,
      before: active !== document.body && Boolean(list.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_PRECEDING) && !active.contains(list),
      inList: list.contains(active),
      inComposer: active.hasAttribute('data-chat-textarea'),
    }
  }, group)
}

/** Where the browser takes a key from a tab of the strip once it is out of the tab list (Firefox stops on the scrollable list first). */
async function nativeStopOutsideList(page: Page, key: 'Tab' | 'Shift+Tab') {
  let landed = await focusDescriptor(page, 'g1')
  for (let presses = 0; presses < 3 && (presses === 0 || landed.inList); presses += 1) {
    await page.keyboard.press(key)
    landed = await focusDescriptor(page, 'g1')
  }
  return landed
}

/** How long the key waits after the arrow, in ms: before the new strip is drawn, as it is, and after (the race moves with the machine's load). */
const KEY_DELAYS = [0, 10, 25, 50, 80, 120, 180, 260, 350]

/** What the keyboard has to say after an arrow and then Tab (or Shift+Tab), at each delay of KEY_DELAYS (one step of the walk each, round the tabs). */
for (const [arrow, key] of [['ArrowRight', 'Shift+Tab'], ['ArrowLeft', 'Shift+Tab'], ['ArrowRight', 'Tab'], ['ArrowLeft', 'Tab']] as const) {
  const where = key === 'Tab' ? 'the first control after the tab list' : 'the control before the tab list'
  test(`${key} right after ${arrow} on a chat tab goes to ${where}, never to the body or the other way`, async ({ browser }) => {
    const { context, page, chats: [a] } = await openTwoPanes(browser, { first: (chats) => [chats[0]!, chats[2]!, chats[3]!] })
    const order = focused(await storedLayout(page)).tabs
    const strip = page.locator('[data-pane-tab-group="g1"]')
    const tab = (id: string) => strip.locator(`[data-pane-tab-id="${id}"]`)
    const settled = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

    // Where the browser itself takes the key from a tab of this strip, out of the tab list: the answer it must give after an arrow.
    await tab(a).focus()
    const expected = await nativeStopOutsideList(page, key)
    expect(expected.inList).toBe(false)
    expect(expected.before).toBe(key === 'Shift+Tab')
    expect(expected.where).not.toMatch(/^body:/)

    // The arrow replaces the strip with the next chat's; the key follows at once, in the gap before the new one is drawn, or
    // as it is drawn, or after.
    let current = a
    for (const delay of KEY_DELAYS) {
      await tab(current).focus()
      const next = order[(order.indexOf(current) + (arrow === 'ArrowRight' ? 1 : -1) + order.length) % order.length]!
      await page.keyboard.press(arrow)
      if (delay > 0) await page.waitForTimeout(delay)
      await page.keyboard.press(key)
      await expect(page.locator(`[data-chat-pane-session="${next}"]`)).toBeVisible()
      await settled()
      await page.waitForTimeout(250)
      expect(await focusDescriptor(page, 'g1'), `${arrow} to ${next}, ${delay}ms, then ${key}`).toEqual(expected)
      // The strip shows the chat the arrow went to, and the key moved nothing else.
      await expect(tab(next)).toHaveAttribute('aria-selected', 'true')
      current = next
    }
    await context.close()
  })
}

test('a chat tab chosen while its transcript is slow comes in front at once, over the chat it left', async ({ browser }) => {
  // The first pane holds a chat with a second one behind it, never opened, so its transcript is fetched on the click.
  const { context, page, chats: [a] } = await openTwoPanes(browser, { first: (chats) => [chats[0]!, chats[2]!] })
  const hidden = focused(await storedLayout(page)).tabs.find((id) => id !== a)!
  // A slow gateway: the chosen chat's transcript answers after a few seconds.
  let release = () => {}
  const answered = new Promise<void>((done) => { release = done })
  await page.route((url) => url.pathname === `/api/sessions/${hidden}`, async (route) => {
    await Promise.race([answered, new Promise((done) => setTimeout(done, 8_000))])
    await route.continue()
  })
  const pane = (id: string) => page.locator(`[data-chat-pane-session="${id}"]`)

  await page.locator(`[data-pane-tab-group="g1"] [data-pane-tab-id="${hidden}"]`).click()

  // Before the transcript answers: the address, the strip and the pane all name the chosen chat.
  await expect.poll(() => address(page), { timeout: 2_000 }).toBe(`/?session=${hidden}`)
  await expect(pane(hidden)).toBeVisible({ timeout: 2_000 })
  await expect(pane(a)).toHaveCount(0)
  await expect(page.locator(`[data-pane-tab-id="${hidden}"]`)).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: artifactPath('held-transcript-chosen-tab-in-front.png') })

  release()
  await expect(pane(hidden)).toBeVisible()
  await expect(pane(a)).toHaveCount(0)
  expect(await address(page)).toBe(`/?session=${hidden}`)
  await context.close()
})

test('a deep link opens its tab in the focused pane', async ({ browser }) => {
  const { context, page, chats: [a, b] } = await openTwoPanes(browser)
  await page.goto('/skills', { waitUntil: 'networkidle' })

  await expect.poll(async () => focused(await storedLayout(page)).activeTab).toBe('app:skills')
  const layout = await storedLayout(page)
  expect(focused(layout).tabs).toEqual(expect.arrayContaining([a, 'app:skills']))
  expect(groupsOf(layout.root).find((group) => group.id === 'g2')!.tabs).toEqual([b])
  await page.screenshot({ path: artifactPath('05-deep-link-skills.png') })
  await context.close()
})

test('a Notes pane behind the focused chat takes a new note into its own tab, leaving the address and focus alone', async ({ browser, request }) => {
  const { context, page, chats: [a] } = await openTwoPanes(browser, { second: () => ['app:notes'], share: 0.65, viewport: { width: 1920, height: 1080 } })
  const notesPane = page.locator('[data-page-in-tab]:visible')
  // Beside the workspace's sidebar the pane is the open note alone, where it opens the newest note by itself.
  await expect(notesPane.locator('[data-notes-page="editor"]')).toBeVisible()

  const title = `Background note ${Date.now()}`
  const created = await request.post('/api/notes', {
    headers: { authorization: `Bearer ${gatewayToken()}` },
    data: { title, body: 'Written while another pane is in front.', path: `e2e-background-${Date.now()}.md` },
  })
  expect(created.ok()).toBe(true)

  // The pane has a note open, in its own tab.
  await expect(notesPane.getByRole('textbox', { name: 'Note title' })).toBeVisible({ timeout: 15_000 })
  await expect.poll(async () => JSON.stringify((await storedLayout(page)).tabState?.['app:notes'] ?? null), { timeout: 15_000 }).toContain('/n/')
  expect(await address(page)).toBe(`/?session=${a}`)
  expect((await storedLayout(page)).focusedGroupId).toBe('g1')
  await page.screenshot({ path: artifactPath('06-notes-behind.png') })
  await context.close()
})

test('the Notes section lists notes in the sidebar, which resizes and keeps its width, and a narrow pane reads one', async ({ browser, request }) => {
  const title = `Narrow note ${Date.now()}`
  const body = 'Readable in a narrow pane.'
  const created = await request.post('/api/notes', {
    headers: { authorization: `Bearer ${gatewayToken()}` },
    data: { title, body, path: `e2e-narrow-${Date.now()}.md` },
  })
  expect(created.ok()).toBe(true)

  const { context, page } = await openTwoPanes(browser, { second: () => ['app:notes'], share: 0.4 })
  const notesPane = page.locator('[data-page-in-tab]:visible')
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Notes', exact: true }).click()
  const sidebar = page.getByRole('complementary', { name: 'Notes' })
  await sidebar.getByRole('button', { name: new RegExp(title) }).click()
  await expect(notesPane.getByLabel('Edit note body')).toContainText(body)
  await page.screenshot({ path: artifactPath('07-notes-sidebar.png') })

  const column = page.locator('[data-chat-list-column]').locator('..')
  const before = (await column.boundingBox())!.width
  const handle = page.getByRole('separator', { name: 'Resize chat list' })
  await handle.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await column.boundingBox())!.width).toBeGreaterThan(before)
  // The column eases to its new width: read it once that transition has finished, not part-way there.
  await column.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
  const widened = (await column.boundingBox())!.width
  await page.reload({ waitUntil: 'networkidle' })
  await expect.poll(async () => (await column.boundingBox())!.width).toBe(widened)
  await context.close()
})
