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
  { label: 'Notes', tab: 'app:notes', address: '/notes' },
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

test('a note behind the focused chat shows what is written to it, leaving the address and focus alone', async ({ browser, request }) => {
  const headers = { authorization: `Bearer ${gatewayToken()}` }
  const created = await request.post('/api/notes', { headers, data: { title: `Background note ${Date.now()}`, body: 'First words.', path: `e2e-background-${Date.now()}.md` } })
  const { note } = await created.json() as { note: { path: string; revision: string } }
  const { context, page, chats: [a] } = await openTwoPanes(browser, { second: () => [`note:${note.path}`], share: 0.65, viewport: { width: 1920, height: 1080 } })
  const notePane = page.locator(`[data-note-tab="${note.path}"]`)
  await expect(notePane.locator('[data-note-file]')).toContainText('First words.')

  const updated = await request.put('/api/notes', { headers, data: { path: note.path, expectedRevision: note.revision, body: 'Written while another pane is in front.' } })
  expect(updated.ok()).toBe(true)

  await expect(notePane.locator('[data-note-file]')).toContainText('Written while another pane is in front.', { timeout: 15_000 })
  expect(await address(page)).toBe(`/?session=${a}`)
  expect((await storedLayout(page)).focusedGroupId).toBe('g1')
  await page.screenshot({ path: artifactPath('06-note-behind.png') })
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
  // A note opens in the focused pane, so the narrow one is focused first.
  await notesPane.click()
  await sidebar.getByRole('radio', { name: 'Agents' }).click()
  await sidebar.getByRole('link', { name: new RegExp(title) }).click()
  const note = page.locator('[data-note-tab]')
  await expect(note.locator('[data-note-file]')).toContainText(body)
  expect((await note.boundingBox())!.width).toBeLessThan(DESKTOP.width / 2)
  expect(focused(await storedLayout(page)).id).toBe('g2')
  await page.screenshot({ path: artifactPath('07-notes-sidebar.png') })

  const column = page.locator('[data-chat-list-column]').locator('..')
  const before = (await column.boundingBox())!.width
  const handle = page.getByRole('separator', { name: 'Resize chat list' })
  await handle.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await column.boundingBox())!.width).toBeGreaterThan(before)
  const widened = (await column.boundingBox())!.width
  await page.reload({ waitUntil: 'networkidle' })
  await expect.poll(async () => (await column.boundingBox())!.width).toBe(widened)
  await context.close()
})

/** The phone (plan D12): one pane drawing the layout's focused tab, and one strip holding every tab of the layout. */
const PHONE = { width: 390, height: 844 }

// The live strip: the swipe-back layer keeps a hidden copy of the screen behind, header and all.
const strip = (page: Page) => page.getByRole('navigation', { name: 'Open tabs' })
const stripTabs = (page: Page) => strip(page).getByRole('tab')
const bottomBar = (page: Page, label: string) => page.locator('nav[aria-label="Primary"]').getByRole('link', { name: label, exact: true })
const frontTab = (page: Page) => strip(page).getByRole('tab', { selected: true }).getAttribute('data-mobile-session-tab')

/** A phone on the sandbox with the desktop's two-pane layout stored, Notes switched on, on the first chat. */
async function openPhone(browser: Browser): Promise<{ context: BrowserContext; page: Page; chats: [string, string] }> {
  const context = await browser.newContext({
    viewport: PHONE,
    screen: PHONE,
    isMobile: true,
    hasTouch: true,
    extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` },
    recordVideo: { dir: artifactPath('videos'), size: PHONE },
  })
  // Notes is on the More sheet while the calendar holds the bar's third place, whatever the sandbox's config says.
  await context.route('**/api/features', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), notesEnabled: true } })
  })
  const probe = await context.newPage()
  await probe.goto('/', { waitUntil: 'networkidle' })
  const [a, b] = await seededSessionIds(probe)
  await probe.close()
  await context.addInitScript(({ key, a, b }: { key: string; a: string; b: string }) => {
    if (sessionStorage.getItem('tabs-e2e-seeded')) return
    sessionStorage.setItem('tabs-e2e-seeded', '1')
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.removeItem('hundredfold-chat-working-set')
    localStorage.setItem(key, JSON.stringify({
      version: 2,
      auto: false,
      focusedGroupId: 'g1',
      focusHistory: [b, a],
      pinned: [],
      nextId: 3,
      tabState: {},
      root: {
        type: 'split', id: 's1', direction: 'row', sizes: [0.5, 0.5],
        children: [{ type: 'group', id: 'g1', tabs: [a], activeTab: a }, { type: 'group', id: 'g2', tabs: [b], activeTab: b }],
      },
    }))
  }, { key: LAYOUT_KEY, a: a!, b: b! })
  const page = await context.newPage()
  await page.goto(`/?session=${a}`, { waitUntil: 'networkidle' })
  await expect(page.locator(`[data-chat-pane-session="${a}"]`)).toBeVisible()
  return { context, page, chats: [a!, b!] }
}

/** Every running animation has finished: a sheet sliding up is not on screen yet. */
const settledAnimations = (page: Page) => page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'))

/** Opens a More destination from the sheet, which closes as the destination's tab comes in front. */
async function fromMore(page: Page, label: string) {
  await bottomBar(page, 'More').click()
  const sheet = page.getByRole('dialog', { name: 'More' })
  await expect(sheet).toBeVisible()
  await sheet.getByRole('link', { name: label, exact: true }).click()
  await expect(sheet).toBeHidden()
}

test.describe('on a phone (390x844)', () => {
  test('every section is a tab of the one strip, the layout gains only those tabs, a reload restores it, and Back moves focus', async ({ browser }) => {
    const { context, page, chats: [a, b] } = await openPhone(browser)
    const before = await storedLayout(page)

    // From the chat, Back shows the chat list, which is the bar's Chat destination.
    await page.getByRole('button', { name: 'Back to chats' }).click()
    await expect(bottomBar(page, 'Chat')).toHaveAttribute('aria-current', 'page')

    const visits = [
      { open: () => bottomBar(page, 'Todos').click(), tab: 'todos:', address: '/todos' },
      { open: () => fromMore(page, 'Notes'), tab: 'app:notes', address: '/notes' },
      { open: () => fromMore(page, 'Cron'), tab: 'app:cron', address: '/cron' },
      { open: () => fromMore(page, 'Organization'), tab: 'app:org', address: '/org' },
    ]
    for (const visit of visits) {
      await visit.open()
      await expect.poll(() => address(page)).toBe(visit.address)
      await expect.poll(async () => focused(await storedLayout(page)).activeTab).toBe(visit.tab)
      await expect(page.locator(`[data-phone-tab="${visit.tab}"]`)).toBeVisible()
      await expect.poll(() => frontTab(page)).toBe(visit.tab)
      // A page draws inside its tab once its code has loaded: the one pane is not left blank.
      if (visit.tab.startsWith('app:')) {
        await expect.poll(() => page.locator('[data-phone-tab] [data-page-in-tab]').innerText(), { timeout: 15_000 }).not.toBe('')
      }
      if (visit.tab === 'app:cron') await page.screenshot({ path: artifactPath('phone-01-app-tab-in-front.png') })
    }

    // Only those tabs joined the layout, in the pane that had focus; the other pane is as it was.
    const after = await storedLayout(page)
    expect(groupsOf(after.root).map((group) => group.id)).toEqual(groupsOf(before.root).map((group) => group.id))
    expect(groupsOf(after.root)[1]!.tabs).toEqual([b])
    expect([...focused(after).tabs].sort()).toEqual([a, ...visits.map((visit) => visit.tab)].sort())

    // The strip holds every kind, in the layout's reading order.
    await expect(stripTabs(page)).toHaveCount(6)
    expect(await stripTabs(page).evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute('data-mobile-session-tab-kind')))).toEqual(
      expect.arrayContaining(['chat', 'todos', 'app']),
    )
    await page.screenshot({ path: artifactPath('phone-02-strip-mixed-tabs.png') })

    // A reload restores the layout and the tab in front.
    await page.reload({ waitUntil: 'networkidle' })
    await expect.poll(() => address(page)).toBe('/org')
    await expect(page.locator('[data-phone-tab="app:org"]')).toBeVisible()
    expect(groupsOf((await storedLayout(page)).root)).toEqual(groupsOf(after.root))

    // Back moves focus to the tab before, and closes nothing.
    await page.goBack()
    await expect.poll(() => address(page)).toBe('/cron')
    await expect.poll(async () => focused(await storedLayout(page)).activeTab).toBe('app:cron')
    await expect(page.locator('[data-phone-tab="app:cron"]')).toBeVisible()
    expect(groupsOf((await storedLayout(page)).root).map((group) => group.tabs)).toEqual(groupsOf(after.root).map((group) => group.tabs))
    await context.close()
  })

  test('the consoles list lights More; after its back, Back then Forward brings the console to the front again', async ({ browser }) => {
    const { context, page } = await openPhone(browser)
    const created = await page.request.post('/api/terminals', { data: { hostId: 'local' } })
    expect(created.ok()).toBe(true)
    const consoleId = String((await created.json()).id)
    const list = page.getByRole('complementary', { name: 'Consoles' })
    const consoleBack = page.getByRole('button', { name: 'Back to Consoles' })

    // The bar shows on the list, not over a chat.
    await page.getByRole('button', { name: 'Back to chats' }).click()
    await fromMore(page, 'Consoles')
    await expect(list).toBeVisible()
    // The consoles list is a More destination: the bar says so, not Chat.
    await expect(bottomBar(page, 'More')).toHaveAttribute('aria-current', 'page')
    await expect(bottomBar(page, 'Chat')).not.toHaveAttribute('aria-current', 'page')
    await page.screenshot({ path: artifactPath('phone-05-consoles-list.png') })

    await list.locator(`[data-console-row="${consoleId}"]`).click()
    await expect(consoleBack).toBeVisible()
    await expect.poll(() => address(page)).toBe(`/?session=${consoleId}`)

    await consoleBack.click()
    await expect(list).toBeVisible()
    await page.goBack()
    await expect(list).toBeVisible()
    await page.goForward()
    await expect.poll(() => address(page)).toBe(`/?session=${consoleId}`)
    await expect(consoleBack).toBeVisible()
    await expect(list).toBeHidden()
    await page.screenshot({ path: artifactPath('phone-06-console-after-forward.png') })
    await context.close()
  })

  test('the More sheet opens over the tab in front, and closes back to it', async ({ browser }) => {
    const { context, page } = await openPhone(browser)
    await page.goto('/settings', { waitUntil: 'networkidle' })
    await expect(page.locator('[data-phone-tab="app:settings"]')).toBeVisible()

    await bottomBar(page, 'More').click()
    const sheet = page.getByRole('dialog', { name: 'More' })
    await expect(sheet).toBeVisible()
    await expect.poll(() => address(page)).toBe('/more')
    // The tab in front stays drawn under the sheet: the sheet is no page of its own.
    await expect(page.locator('[data-phone-tab="app:settings"]')).toBeAttached()
    await settledAnimations(page)
    await page.screenshot({ path: artifactPath('phone-03-more-sheet.png') })

    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect.poll(() => address(page)).toBe('/settings')
    await expect(page.locator('[data-phone-tab="app:settings"]')).toBeVisible()
    await context.close()
  })

  test('a gateway file opens as the viewer\'s pushed view, whose back control focuses the tab before it', async ({ browser }) => {
    const { context, page, chats: [a] } = await openPhone(browser)
    const upload = await page.request.post('/api/files', {
      multipart: { file: { name: 'screenshot.png', mimeType: 'image/png', buffer: await page.screenshot() } },
    })
    expect(upload.ok()).toBe(true)
    const { id } = await upload.json() as { id: string }
    await page.goto(`/view?${new URLSearchParams({ src: `/api/files/${id}`, name: 'screenshot.png' })}`, { waitUntil: 'networkidle' })

    const view = page.locator('[data-phone-tab^="view:"]')
    await expect(view).toBeVisible()
    await expect(view.locator('img')).toBeVisible()
    await page.screenshot({ path: artifactPath('phone-04-view-tab-pushed.png') })

    await page.getByRole('button', { name: /^Back to / }).click()
    await expect.poll(() => address(page)).toBe(`/?session=${a}`)
    await expect(page.locator(`[data-chat-pane-session="${a}"]`)).toBeVisible()
    await context.close()
  })
})
