// What the Notes browser tests share: made-up notes, a way into the app, and the things on its screen.
import fs from 'node:fs'
import path from 'node:path'
import { expect, type Browser, type Locator, type Page } from '@playwright/test'
import { gatewayToken } from '../chat-grid-drop/chat-grid-drop.helpers'

const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }
const LAYOUT_KEY = 'hundredfold-chat-split-layout'

/** Titles and text that appear nowhere in the files' names, so a search of the browser's storage can tell. */
const NOTES = [
  { file: 'product/alpha.md', title: 'Harvest calendar', body: 'Pick the early apples before the frost.' },
  { file: 'product/beta.md', title: 'Lantern workshop', body: 'Order paper and cane for twenty lanterns.' },
  { file: 'research/gamma.md', title: 'Tide tables', body: 'Low water comes later every day.' },
]
const tabId = (file: string) => `note:knowledge/${file}`
const [alpha, beta, gamma] = NOTES.map((note) => tabId(note.file)) as [string, string, string]

interface Group { id: string; tabs: string[]; activeTab: string; previewTab?: string; previewNote?: string }

function writeNote(file: string, title: string, body: string): void {
  const target = path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'knowledge', file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, `# ${title}\n\n${body}\n`)
}

/** The notes every test starts from, as files of the sandbox's knowledge folder. */
function seedNotes(): void {
  for (const note of NOTES) writeNote(note.file, note.title, note.body)
}

/** `unfolded` leaves agents' shelf and folders as a reader who had opened them would, so their rows are on screen. */
async function open(browser: Browser, { viewport = DESKTOP, at, unfolded = true }: { viewport?: { width: number; height: number }; at?: string; unfolded?: boolean } = {}) {
  // No service worker: it would answer before a test's stand-in route could.
  const context = await browser.newContext({ viewport, screen: viewport, serviceWorkers: 'block', extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` } })
  await context.addInitScript((open) => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.setItem('hundredfold-chat-list-open', 'true')
    const folds = 'hundredfold:notes-folds:v1'
    if (open && !localStorage.getItem(folds)) localStorage.setItem(folds, JSON.stringify({ agents: true, 'agents:product': true, 'agents:research': true }))
  }, unfolded)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/', { waitUntil: 'networkidle' })
  // The sandbox's three idle chats (scripts/hundredfold-sandbox.sh --seed).
  const listed = await (await page.request.get('/api/sessions')).json() as { sessions?: Array<{ id: string }> } | Array<{ id: string }>
  const chat = (Array.isArray(listed) ? listed : listed.sessions!)[0]!.id
  if (viewport === PHONE) await page.goto(at ?? '/notes/all', { waitUntil: 'networkidle' })
  else {
    await page.goto(at ?? `/?session=${chat}`, { waitUntil: 'networkidle' })
    if (!at) {
      await page.locator('nav[aria-label="Primary"]').getByRole('button', { name: 'Notes', exact: true }).click()
      await expect(sidebar(page)).toBeVisible()
    }
  }
  return { context, page, chat, errors }
}

const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Notes' })
const row = (page: Page, title: string) => sidebar(page).getByRole('link', { name: new RegExp(title) })
const tab = (page: Page, id: string) => page.locator(`[data-pane-tab-id="${id}"]`)
const cell = (page: Page, id: string) => page.locator(`[data-pane-tab-cell="${id}"]`)
const strip = (page: Page, groupId: string) => page.locator(`[data-pane-tab-group="${groupId}"]`)

async function groups(page: Page): Promise<Group[]> {
  return page.evaluate((key) => {
    const walk = (node: { type?: string; children?: unknown[] } | null): unknown[] => (!node ? [] : node.type === 'group' ? [node] : (node.children ?? []).flatMap((child) => walk(child as never)))
    return walk((JSON.parse(localStorage.getItem(key) ?? 'null') as { root: never } | null)?.root ?? null)
  }, LAYOUT_KEY) as Promise<Group[]>
}
const tabsOf = async (page: Page) => (await groups(page)).map((group) => group.tabs)

/** A real pointer drag, which every engine turns into the browser's own drag and drop. */
async function drag(page: Page, from: Locator, to: Locator, at: { x: number; y: number } = { x: 0.5, y: 0.5 }) {
  const source = (await from.boundingBox())!
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(source.x + source.width / 2 + 12, source.y + source.height / 2 + 12, { steps: 4 })
  const target = (await to.boundingBox())!
  await page.mouse.move(target.x + target.width * at.x, target.y + target.height * at.y, { steps: 12 })
  await page.mouse.move(target.x + target.width * at.x + 1, target.y + target.height * at.y + 1, { steps: 2 })
  await page.mouse.up()
}
const pane = (page: Page, key: string) => page.locator(`[data-chat-grid-pane="${key}"]`)

/**
 * Brings the sidebar to Notes. The rail's button folds a sidebar that already shows them, so it is pressed only while it
 * is not the current one: the rail says that as soon as it is drawn, which the sidebar itself may not be.
 */
async function intoNotes(page: Page): Promise<void> {
  const rail = page.locator('nav[aria-label="Primary"]').getByRole('button', { name: 'Notes', exact: true })
  await expect(rail).toBeVisible()
  if ((await rail.getAttribute('aria-current')) !== 'page') await rail.click()
  await expect(sidebar(page)).toBeVisible()
}

/** The note drawn in its tab, by the title on its file. */
const shown = (page: Page) => page.locator('[data-note-file]').getByRole('heading', { level: 1 })

export { DESKTOP, PHONE, LAYOUT_KEY, NOTES, alpha, beta, gamma, tabId, writeNote, seedNotes, open, sidebar, row, tab, cell, strip, groups, tabsOf, drag, pane, shown, intoNotes }
export type { Group }
