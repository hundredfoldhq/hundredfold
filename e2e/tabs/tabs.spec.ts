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
  { label: 'Limits', tab: 'app:limits', address: '/limits' },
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

/** The second pane's tabs, its share of the width, and the window's size; by default a second chat, half of a desktop. */
interface PaneOptions { second?: (chat: string) => string[]; share?: number; viewport?: { width: number; height: number } }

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
  const [a, b] = await seededSessionIds(probe)
  await probe.close()
  const second = options.second?.(b!) ?? [b!]
  const share = options.share ?? 0.5
  await context.addInitScript(({ key, a, second, share }: { key: string; a: string; second: string[]; share: number }) => {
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
        children: [{ type: 'group', id: 'g1', tabs: [a], activeTab: a }, { type: 'group', id: 'g2', tabs: second, activeTab: second[0] }],
      },
    }))
  }, { key: LAYOUT_KEY, a: a!, second, share })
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
  const cronTab = page.locator('[data-pane-tab-id="app:cron"]')
  await cronTab.hover()
  await cronTab.getByRole('button', { name: /Close tab/ }).click()
  await expect.poll(async () => groupsOf((await storedLayout(page)).root).flatMap((group) => group.tabs)).not.toContain('app:cron')
  await expect.poll(() => address(page)).toBe('/hooks')
  await page.goBack()
  await expect.poll(async () => focused(await storedLayout(page)).activeTab).toBe('app:cron')
  await expect.poll(() => address(page)).toBe('/cron')
  expect(focused(await storedLayout(page)).tabs).toContain(a)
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
  // Wide enough for Notes' three columns, where it opens the newest note by itself.
  const { context, page, chats: [a] } = await openTwoPanes(browser, { second: () => ['app:notes'], share: 0.65, viewport: { width: 1920, height: 1080 } })
  const notesPane = page.locator('[data-page-in-tab]:visible')
  await expect(notesPane.locator('[data-notes-columns]')).toBeVisible()

  const title = `Background note ${Date.now()}`
  const created = await request.post('/api/notes', {
    headers: { authorization: `Bearer ${gatewayToken()}` },
    data: { title, body: 'Written while another pane is in front.', path: `e2e-background-${Date.now()}.md` },
  })
  expect(created.ok()).toBe(true)

  // The pane picks the note up and opens it, in its own tab.
  await expect(notesPane.getByRole('button', { name: new RegExp(title) })).toBeVisible({ timeout: 15_000 })
  await expect.poll(async () => JSON.stringify((await storedLayout(page)).tabState?.['app:notes'] ?? null), { timeout: 15_000 }).toContain('/n/')
  expect(await address(page)).toBe(`/?session=${a}`)
  expect((await storedLayout(page)).focusedGroupId).toBe('g1')
  await page.screenshot({ path: artifactPath('06-notes-behind.png') })
  await context.close()
})

test('Notes stacks folders, list and note in a pane too narrow for its three columns, and a note still reads there', async ({ browser, request }) => {
  const title = `Narrow note ${Date.now()}`
  const body = 'Readable in a pane too narrow for three columns.'
  const created = await request.post('/api/notes', {
    headers: { authorization: `Bearer ${gatewayToken()}` },
    data: { title, body, path: `e2e-narrow-${Date.now()}.md` },
  })
  expect(created.ok()).toBe(true)

  const { context, page } = await openTwoPanes(browser, { second: () => ['app:notes'], share: 0.4 })
  const notesPane = page.locator('[data-page-in-tab]:visible')
  await expect(notesPane.getByRole('heading', { name: 'Folders' })).toBeVisible()
  await expect(notesPane.locator('[data-notes-columns]')).toHaveCount(0)
  await page.screenshot({ path: artifactPath('07-notes-narrow-pane.png') })

  // Drill in: folders, then the list, then the note, whose body reads inside the pane.
  // The first click lands, though the pane sits behind: focusing the pane on that click must not undo it.
  await notesPane.getByRole('button', { name: 'All Notes' }).first().click()
  await expect(notesPane.getByRole('heading', { name: 'All Notes' })).toBeVisible()
  await notesPane.getByRole('button', { name: new RegExp(title) }).click()
  await expect(notesPane.getByLabel('Edit note body')).toContainText(body)
  await page.screenshot({ path: artifactPath('11-notes-narrow-pane-note.png') })
  // A wide window, a narrow pane: the way back is there all the same.
  await notesPane.getByRole('button', { name: 'Back to All Notes' }).click()
  await expect(notesPane.getByRole('heading', { name: 'All Notes' })).toBeVisible()
  await context.close()
})
