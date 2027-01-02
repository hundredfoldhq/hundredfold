// A note's history on a real gateway (specs/025-notes-canvas, User Story 6): the person at the app, an agent saving
// through its own tools, and a second account the note is shared with. Every word and name is made up.
// With HUNDREDFOLD_VERIFY_AUTH=on the gateway asks for sign-in, which a second account needs.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { intoNotes, sidebar, newOwnNote } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'
import { hold, serveApps } from './app-notes'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

/** The person at the app: paired with the gateway where it asks for sign-in, and sending no token either way. */
async function open(browser: Browser) {
  const context = await browser.newContext({ viewport: DESKTOP, serviceWorkers: 'block' })
  await context.addInitScript(() => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.setItem('hundredfold-chat-list-open', 'true')
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  if (process.env.HUNDREDFOLD_VERIFY_AUTH === 'on') {
    const home = process.env.HUNDREDFOLD_VERIFY_HOME!
    const said = execFileSync(process.execPath, [path.resolve('packages/hundredfold/dist/bin/hundredfold.js'), 'pair'], { env: { PATH: process.env.PATH, HOME: path.dirname(home), HUNDREDFOLD_HOME: home }, encoding: 'utf8' })
    const paired = await page.request.post('/api/auth/pair', { data: { code: /Code:\s*(\S+)/.exec(said)![1] } })
    expect(paired.ok(), `pairing answered ${paired.status()}`).toBe(true)
  }
  await page.goto('/', { waitUntil: 'networkidle' })
  const listed = await (await page.request.get('/api/sessions')).json() as { sessions?: Array<{ id: string }> } | Array<{ id: string }>
  const chat = (Array.isArray(listed) ? listed : listed.sessions!)[0]!.id
  await page.goto(`/?session=${chat}`, { waitUntil: 'networkidle' })
  await page.locator('nav[aria-label="Primary"]').getByRole('button', { name: 'Notes', exact: true }).click()
  await expect(sidebar(page)).toBeVisible()
  return { context, page, chat, errors }
}

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const words = (page: Page) => tabOf(page).locator('affine-page-root')
const panel = (page: Page) => tabOf(page).getByRole('complementary', { name: 'History' })
const version = (page: Page) => tabOf(page).getByRole('region', { name: 'Earlier version' })
const change = (page: Page, said: RegExp) => panel(page).locator('[data-change]').filter({ hasText: said })
const versions = (page: Page) => panel(page).getByRole('button', { name: /^View the note at/ })
const notice = (page: Page) => tabOf(page).locator('[data-note-agent-notice]')
const line = (page: Page, said: string) => words(page).locator('[data-block-id]').filter({ hasText: said }).last()
/** The mark beside a line, as the stylesheet draws it. */
const mark = (page: Page, said: string) => () => line(page, said).evaluate((element) => getComputedStyle(element, '::before').content)
const toggle = (row: ReturnType<typeof change>) => row.getByRole('button').first()

const registry = () => {
  const db = new DatabaseSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'sessions', 'registry.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  return db
}

/** The sandbox chat the agent speaks from is given to an employee with a name and a picture. */
function employ(chat: string): void {
  const department = path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'org', 'workshop')
  fs.mkdirSync(department, { recursive: true })
  fs.writeFileSync(path.join(department, 'department.yaml'), 'name: workshop\ndisplayName: Workshop\n')
  fs.writeFileSync(path.join(department, 'release-agent.yaml'), 'name: release-agent\ndisplayName: Release agent\ndepartment: workshop\nrank: employee\nengine: claude\nmodel: sonnet\nemoji: "🚢"\npersona: Made up for a test.\n')
  const db = registry()
  db.prepare("UPDATE sessions SET employee = 'release-agent' WHERE id = ?").run(chat)
  db.close()
}

test.afterEach(() => {
  const db = registry()
  db.exec("UPDATE sessions SET employee = NULL WHERE employee = 'release-agent'")
  db.exec('DELETE FROM session_note_marks')
  db.close()
})

async function ready(page: Page) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
}

async function saved(page: Page) {
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
}

async function newNote(page: Page, title: string, first: string): Promise<string> {
  await intoNotes(page)
  await newOwnNote(page)
  await ready(page)
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type(title)
  await page.keyboard.press('Enter')
  await page.keyboard.type(first)
  await saved(page)
  return new URL(page.url()).pathname.split('/').at(-1)!
}

async function addLine(page: Page, line: string) {
  await words(page).locator('v-line').last().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type(line)
  await saved(page)
}

/** An agent that adds a line to the note through its own tools. */
async function agentAt(chat: string, note: string) {
  const agent = noteTools(chat)
  await agent.start()
  return {
    async add(line: string) {
      const read = await agent.call('read_note', { path: `people/${note}.md` })
      expect(read.refused, read.text).toBe(false)
      const done = await agent.call('update_note', { path: `people/${note}.md`, expectedRevision: JSON.parse(read.text).note.revision, append: line })
      expect(done.refused, done.text).toBe(false)
    },
    stop: () => agent.stop(),
  }
}

/**
 * The agent writes two lines while nobody has the note open. A note keeps a version before a change only if the last is
 * ten minutes old, so the one it was made with is put back that far: the note then keeps one of what the person wrote.
 */
async function writtenWhileAway(left: Page, chat: string, note: string, errors: string[]): Promise<Page> {
  const address = left.url()
  const context = left.context()
  await left.close()
  // The gateway holds a note for a minute after its last page has gone, with what it knows of the note's versions.
  await new Promise((done) => setTimeout(done, 63_000))
  const db = registry()
  const made = db.prepare('SELECT id, at FROM human_note_versions WHERE note_id = ?').all(note) as Array<{ id: string; at: string }>
  const put = db.prepare('UPDATE human_note_versions SET at = ? WHERE id = ?')
  for (const version of made) put.run(new Date(Date.now() - 11 * 60_000).toISOString(), version.id)
  const agent = await agentAt(chat, note)
  await agent.add('Print the posters.')
  await agent.add('Order the chairs.')
  agent.stop()
  // Once it has kept the new one, the first goes back to when it was made.
  for (const version of made) put.run(version.at, version.id)
  db.close()
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(address, { waitUntil: 'networkidle' })
  await ready(page)
  await expect(words(page)).toContainText('Order the chairs.')
  return page
}

async function openHistory(page: Page) {
  await tabOf(page).locator('[data-note-more]').click()
  await page.getByRole('menuitem', { name: 'History' }).click()
  await expect(panel(page).locator('[data-change], [data-version]').first().or(panel(page).getByText('No changes to show.'))).toBeVisible()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/** Opens the search by `ask`, and presses the result that is this note's words. */
async function search(page: Page, note: string, sought: string, ask: () => Promise<void>) {
  await ask()
  await page.getByPlaceholder('Search Todos, chats, notes').fill(sought)
  await page.getByTestId(`search-row-note:${note}`).click({ timeout: 30_000 })
}

/** An account, an instance owner's unless said, made by an invitation and signed in on a browser of its own. */
async function newAccount(browser: Browser, inviter: Page, name: string, instanceRole: 'owner' | 'member' = 'owner') {
  const email = `${name.split(' ')[0]!.toLowerCase()}@example.test`
  const invited = await send(inviter, 'POST', '/api/people/invites', { email, instanceRole }) as { link: string }
  const context = await browser.newContext({ viewport: DESKTOP, serviceWorkers: 'block' })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  await send(page, 'POST', '/api/auth/invites/accept', { token: invited.link.split('#')[1], displayName: name, password: 'made-up-for-a-test-1' })
  const db = registry()
  const id = (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string }).id
  db.close()
  await page.goto('/', { waitUntil: 'networkidle' })
  return { context, page, id }
}

/** Asked by the page itself, as the app asks. */
async function send(page: Page, method: string, url: string, body: unknown): Promise<unknown> {
  const answered = await page.evaluate(async ([how, to, asked]) => {
    const reply = await fetch(to as string, { method: how as string, headers: { 'content-type': 'application/json' }, body: asked as string })
    return { ok: reply.ok, status: reply.status, text: await reply.text() }
  }, [method, url, JSON.stringify(body)])
  expect(answered.ok, `${method} ${url}: ${answered.status} ${answered.text}`).toBe(true)
  return JSON.parse(answered.text)
}

test('the history says who changed what, takes one change back, shows a version and restores it', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser)
  employ(first.chat)
  const note = await newNote(first.page, 'Launch list', 'Book the hall.')
  // Long enough that what the agent adds at the end is out of sight from the top.
  for (let index = 0; index < 30; index++) await first.page.keyboard.press('Enter')
  await saved(first.page)
  const page = await writtenWhileAway(first.page, first.chat, note, first.errors)
  await addLine(page, 'Ring the florist.')
  await expect(notice(page)).toBeVisible()

  // The history says what the agents' notice says, which is out of sight while it is open, and not closed.
  await openHistory(page)
  await expect(notice(page)).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(notice(page)).toBeVisible()

  await openHistory(page)
  await expect(panel(page)).toBeFocused()
  await expect(panel(page).getByRole('heading', { name: 'Today' })).toBeVisible()
  // The agent's two saves, made in a row, are one row.
  const agents = change(page, /Release agent changed 2 lines/)
  await expect(agents).toHaveCount(1)
  await expect(change(page, /You/).first()).toBeVisible()
  await expect(versions(page).first()).toBeVisible()

  // An open row marks its lines in the note, and brings them into view.
  const own = change(page, /You changed 1 line/).first()
  await toggle(own).click()
  await expect.poll(mark(page, 'Ring the florist.')).toBe('""')
  await expect(line(page, 'Ring the florist.')).toBeInViewport()
  await toggle(own).click()
  await expect.poll(mark(page, 'Ring the florist.')).toBe('none')
  await line(page, 'Book the hall.').scrollIntoViewIfNeeded()
  await expect(line(page, 'Print the posters.')).not.toBeInViewport()
  await toggle(agents).click()
  await expect(line(page, 'Print the posters.')).toBeInViewport()

  // One undo takes both back, and what a person wrote stands.
  await agents.getByRole('button', { name: 'Undo these 2 changes' }).click()
  await expect(agents).toContainText('All 2 changes were taken back.')
  await expect(words(page)).not.toContainText('Print the posters.')
  await expect(words(page)).not.toContainText('Order the chairs.')
  await expect(words(page)).toContainText('Ring the florist.')
  await expect(change(page, /You took back 2 of Release agent’s changes/)).toHaveCount(1)
  await expect(agents).toContainText('taken back')

  // The newest version is from before the agent wrote. Looking at it changes nothing.
  const before = versions(page).first()
  await before.focus()
  await page.keyboard.press('Enter')
  await expect(version(page).getByRole('heading')).toBeFocused()
  await expect(version(page)).toContainText('Book the hall.')
  await expect(version(page)).not.toContainText('Ring the florist.')
  await page.keyboard.press('Escape')
  await expect(version(page)).toHaveCount(0)
  await expect(before).toBeFocused()
  await expect(words(page)).toContainText('Ring the florist.')

  // A version that is not to be put back is said to be so, in the gateway's words. It stays open, and its words can be copied.
  await page.route('**/api/human-notes/*/versions/*/restore', (request) =>
    request.fulfill({ status: 422, json: { code: 'version_too_large', error: 'This version is too large to put back.' } }))
  await before.click()
  await version(page).getByRole('button', { name: 'Restore this version…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(page.getByText('This version is too large to put back. You can still open it and copy its text.').first()).toBeVisible()
  const kept = version(page).getByText('Book the hall.')
  expect(await kept.evaluate((element) => { getSelection()!.selectAllChildren(element); return getSelection()!.toString() })).toBe('Book the hall.')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/history-restore-refused.png` })
  await page.unroute('**/api/human-notes/*/versions/*/restore')
  await version(page).getByRole('button', { name: 'Back' }).click()

  // A search for words of the note leaves the version that is in front of them.
  await before.click()
  await expect(version(page)).toBeVisible()
  await search(page, note, 'florist', () => page.keyboard.press('Control+k'))
  await expect(version(page)).toHaveCount(0)
  await expect(panel(page)).toBeVisible()
  await expect(words(page).locator('[data-note-found]')).toContainText('Ring the florist.')
  await expect(words(page).locator('[data-note-found]')).toBeInViewport()

  // Restoring asks first, says what goes, and is itself a change that can be taken back.
  await before.click()
  await version(page).getByRole('button', { name: 'Restore this version…' }).click()
  const asked = page.getByRole('dialog')
  await expect(asked).toContainText('by everybody, is taken out of the note')
  await expect(asked).toContainText('you can take it back')
  await asked.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(version(page)).toHaveCount(0)
  await expect(panel(page).locator('[data-note-restored]')).toContainText('The note was restored to how it was at')
  await expect(words(page)).not.toContainText('Ring the florist.')
  await expect(words(page)).toContainText('Book the hall.')
  await expect(change(page, /You restored an earlier version/)).toHaveCount(1)
  await panel(page).locator('[data-note-restored]').getByRole('button', { name: 'Take back the restore' }).click()
  await expect(panel(page).locator('[data-note-restored]')).toContainText('The restore was taken back.')
  await expect(words(page)).toContainText('Ring the florist.')

  await page.keyboard.press('Escape')
  await expect(panel(page)).toHaveCount(0)
  await expect(tabOf(page).getByRole('button', { name: 'More' })).toBeFocused()

  // On a phone the list covers the note, and a version covers the list.
  await page.setViewportSize(PHONE)
  await openHistory(page)
  await expect(words(page)).toBeHidden()
  // An open row's lines are shown above the history, which takes the lower part meanwhile.
  await toggle(change(page, /You changed 1 line/).first()).click()
  await expect(words(page)).toBeVisible()
  await expect(line(page, 'Ring the florist.')).toBeInViewport()
  await expect.poll(async () => {
    const [shown, list] = [await line(page, 'Ring the florist.').boundingBox(), await panel(page).boundingBox()]
    return shown!.y + shown!.height <= list!.y
  }).toBe(true)
  await toggle(change(page, /You changed 1 line/).first()).click()
  await expect(words(page)).toBeHidden()
  await versions(page).first().click()
  await expect(version(page)).toBeVisible()
  await expect(panel(page)).toBeHidden()
  await version(page).getByRole('button', { name: 'Back' }).click()
  await expect(panel(page)).toBeVisible()
  await panel(page).getByRole('button', { name: 'Close history' }).click()
  await expect(words(page)).toBeVisible()

  // Words taken out in the editor, and nothing put in, are said as that.
  await page.setViewportSize(DESKTOP)
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await line(page, 'Ring the florist.').locator('v-line').click()
  await page.keyboard.press('End')
  for (let index = 0; index < 8; index++) await page.keyboard.press('Backspace')
  await saved(page)
  await openHistory(page)
  const taken = change(page, /You took words out of 1 line/)
  await expect(taken).toHaveCount(1)

  // Typing somewhere else with a row open: the row takes the new line up, and the note stays where the typing is.
  const row = panel(page).locator(`[data-change="${await taken.getAttribute('data-change')}"]`)
  await toggle(row).click()
  await expect(line(page, 'Ring the')).toBeInViewport()
  // The note goes to it smoothly.
  await page.waitForTimeout(800)
  await line(page, 'Book the hall.').scrollIntoViewIfNeeded()
  await line(page, 'Book the hall.').locator('v-line').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Buy tape.')
  await saved(page)
  await expect(row).toContainText('changed 2 lines')
  await page.waitForTimeout(1500)
  await expect(line(page, 'Buy tape.')).toBeInViewport()
  // WebKit says the first where the list narrows the editor, which watches its own size, and the second of a request that
  // a reload cut off: nothing is lost by either.
  expect(first.errors.filter((error) => !error.startsWith('ResizeObserver loop') && !/^\S*\/api\/\S+ due to access control checks\.$/.test(error))).toEqual([])
  await first.context.close()
})

test('an app in an earlier version is a still box with its name', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser)
  employ(first.chat)
  await serveApps(first.page)
  // The apps there are were asked for as the page loaded.
  await first.page.reload({ waitUntil: 'networkidle' })
  const note = await newNote(first.page, 'Seed list', 'Sow the beans.')
  const agent = await agentAt(first.chat, note)
  await agent.add('```app\nseed-box\n```')
  agent.stop()
  await expect(tabOf(first.page).locator('affine-page-root [data-note-app-bar]')).toContainText('Seed box')
  const page = await writtenWhileAway(first.page, first.chat, note, first.errors)
  await serveApps(page)
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await openHistory(page)
  await versions(page).first().click()
  await expect(version(page)).toContainText('Sow the beans.')
  const box = version(page).locator('[data-note-app-first]')
  await expect(box).toHaveText('Seed box')
  await expect(box.locator('button, a')).toHaveCount(0)
  await expect(version(page).locator('iframe')).toHaveCount(0)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/history-version-app.png` })
  await first.context.close()
})

test('an app put on the canvas, moved and taken off again reads as the canvas, and no line', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser)
  const page = first.page
  await serveApps(page)
  // The apps there are were asked for as the page loaded.
  await page.reload({ waitUntil: 'networkidle' })
  const note = await newNote(page, 'Seed list', 'Sow the beans.')
  const tools = tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })
  const app = tabOf(page).locator('note-app-on-canvas')
  /** What was done so far is over, and an hour old, so that what is done next has a row of its own. */
  const anHourOn = async () => {
    await page.reload({ waitUntil: 'networkidle' })
    await ready(page)
    const db = registry()
    const open = db.prepare('SELECT count(*) AS n FROM human_note_changes WHERE note_id = ? AND ended_at IS NULL')
    await expect.poll(() => (open.get(note) as { n: number }).n).toBe(0)
    const put = db.prepare('UPDATE human_note_changes SET started_at = ?, ended_at = ? WHERE id = ?')
    const back = (at: string) => new Date(Date.parse(at) - 60 * 60_000).toISOString()
    for (const one of db.prepare('SELECT id, started_at, ended_at FROM human_note_changes WHERE note_id = ?').all(note) as Array<{ id: string; started_at: string; ended_at: string }>) {
      put.run(back(one.started_at), back(one.ended_at), one.id)
    }
    db.close()
    await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
    await expect(tools).toBeVisible()
  }
  /** Where the app stands from the page's card, which is the same however the view of the canvas is moved. */
  const stands = async () => (await app.boundingBox())!.x - (await tabOf(page).locator('affine-edgeless-note').first().boundingBox())!.x
  /** The newest row of the history, which is then closed again. */
  const reads = async (said: string) => {
    await saved(page)
    await openHistory(page)
    await expect(panel(page).locator('[data-change]').first()).toContainText(said)
    await expect(panel(page).locator('[data-change]').first()).not.toContainText('line')
    await panel(page).getByRole('button', { name: 'Close history' }).click()
    // The canvas has the room back, and moves its view once it has seen that.
    await expect(panel(page)).toHaveCount(0)
    await page.waitForTimeout(500)
  }

  await anHourOn()
  const item = page.getByRole('navigation').getByRole('button', { name: 'Seed box' }).or(page.getByRole('navigation').getByRole('link', { name: 'Seed box' })).first()
  await hold(page, item, { x: 900, y: 450 })
  await page.mouse.up()
  await expect(app).toHaveCount(1)
  await reads('You changed the canvas')

  const put = await stands()
  const bar = (await app.locator('[data-note-app-bar]').boundingBox())!
  // Dragged by its bar: a press that lets go first would go into it.
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
  await page.mouse.down()
  await page.mouse.move(bar.x + bar.width / 2 - 150, bar.y + 90, { steps: 8 })
  await page.mouse.up()
  await expect.poll(stands).toBeLessThan(put - 60)
  await reads('You changed the canvas')

  await anHourOn()
  const there = (await app.locator('[data-note-app-bar]').boundingBox())!
  await page.mouse.click(there.x + there.width / 2, there.y + there.height / 2)
  await page.keyboard.press('Delete')
  await expect(app).toHaveCount(0)
  await reads('You changed the canvas')
  await first.context.close()
})

test('on the canvas the history stands beside it, goes to a card, and a version closes back onto it', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser)
  employ(first.chat)
  const note = await newNote(first.page, 'Garden plan', 'Beds along the south wall.')
  const page = await writtenWhileAway(first.page, first.chat, note, first.errors)
  const tools = tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })
  const canvas = tabOf(page).locator('affine-edgeless-root')
  const written = canvas.locator('[data-block-id]').filter({ hasText: 'Seeds to order.' }).last()
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(tools).toBeVisible()
  await page.mouse.dblclick(1150, 420)
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.isContentEditable)).toBe(true)
  await page.keyboard.type('Seeds to order.')
  // Out of the card's words, and then out of the card.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await saved(page)

  await openHistory(page)
  await expect(tools).toBeVisible()
  // The card is taken out of sight, and opening its row goes to it.
  await page.mouse.move(600, 600)
  await page.mouse.wheel(0, 3000)
  await expect(written).not.toBeInViewport()
  const own = change(page, /You changed 1 line/).first()
  await toggle(own).click()
  await expect(written).toBeInViewport()
  await expect.poll(() => written.evaluate((element) => getComputedStyle(element, '::before').content)).toBe('""')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/history-canvas-wide.png` })

  // With the row still open, the page and then the canvas again: it comes back with the card in the middle.
  const centred = () => expect.poll(async () => {
    const [card, area] = [await written.boundingBox(), await canvas.boundingBox()]
    return card && area ? Math.abs(card.x + card.width / 2 - area.x - area.width / 2) : Number.POSITIVE_INFINITY
  }).toBeLessThan(60)
  await centred()
  await tabOf(page).locator('[data-note-more]').click()
  await page.getByRole('menuitem', { name: 'Show as page' }).click()
  await expect(words(page)).toContainText('Beds along the south wall.')
  await expect(canvas).toHaveCount(0)
  await tabOf(page).locator('[data-note-more]').click()
  await page.getByRole('menuitem', { name: 'Show as canvas' }).click()
  await centred()

  await versions(page).first().click()
  await expect(version(page)).toContainText('Beds along the south wall.')
  await expect(canvas).toBeHidden()
  await version(page).getByRole('button', { name: 'Back' }).click()
  await expect(version(page)).toHaveCount(0)
  await expect(tools).toBeVisible()
  await expect(written).toBeInViewport()

  await panel(page).getByRole('button', { name: 'Close history' }).click()
  // A window made as narrow as a phone opens the note again, as its page.
  await page.setViewportSize(PHONE)
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(canvas).toBeVisible()
  await openHistory(page)
  await expect(canvas).toBeHidden()
  await toggle(change(page, /You changed 1 line/).first()).click()
  await expect(written).toBeInViewport()
  await expect.poll(async () => {
    const [shown, list] = [await written.boundingBox(), await panel(page).boundingBox()]
    return shown!.y + shown!.height <= list!.y
  }).toBe(true)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/history-canvas-phone.png` })
  // Where the history covers the note, a search for words of the note closes it.
  await search(page, note, 'south wall', async () => {
    await tabOf(page).locator('[data-note-more]').click()
    await page.getByRole('menuitem', { name: 'Search…' }).click()
  })
  await expect(panel(page)).toHaveCount(0)
  await expect(words(page).locator('[data-note-found]')).toContainText('Beds along the south wall.')
  await expect(words(page).locator('[data-note-found]')).toBeInViewport()
  await first.context.close()
})

test('a history of several hundred changes opens at once and scrolls to its end', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser)
  const page = first.page
  const note = await newNote(page, 'Long history', 'Start.')
  const db = registry()
  // Each row is looked up in the note, so each names the blocks the note's own first words did.
  const { blocks } = db.prepare("SELECT blocks FROM human_note_changes WHERE note_id = ? AND kind = 'edit' LIMIT 1").get(note) as { blocks: string }
  const add = db.prepare(`INSERT INTO human_note_changes (id, note_id, "by", session_id, started_at, ended_at, kind, blocks, shown)
    VALUES (?, ?, '@operator', NULL, ?, ?, 'edit', ?, 1)`)
  const from = Date.now() - 20 * 86_400_000
  db.exec('BEGIN')
  for (let index = 0; index < 600; index++) {
    const at = new Date(from + index * 40 * 60_000).toISOString()
    add.run(`long${String(index).padStart(12, '0')}`, note, at, at, blocks)
  }
  db.exec('COMMIT')
  db.close()

  await tabOf(page).getByRole('button', { name: 'More' }).click()
  const started = Date.now()
  await page.getByRole('menuitem', { name: 'History' }).click()
  const oldest = panel(page).locator('[data-change="long000000000000"]')
  await expect(oldest).toBeAttached()
  const took = Date.now() - started
  console.log(`600 changes opened in ${took} ms`)
  // About 1.2 s on a quiet machine. The bound is wide of that, so that only a history that has become slow fails it.
  expect(took).toBeLessThan(5000)
  expect(await panel(page).locator('[data-change]').count()).toBeGreaterThanOrEqual(600)
  await oldest.scrollIntoViewIfNeeded()
  await expect(oldest).toBeInViewport()
  await first.context.close()
})

test('pictures of the history, wide and on a phone, in light and dark', async ({ browser }) => {
  test.skip(!SHOTS, 'HUNDREDFOLD_VERIFY_SHOTS names where to put them')
  test.setTimeout(240_000)
  const first = await open(browser)
  employ(first.chat)
  const note = await newNote(first.page, 'Launch list', 'Book the hall.')
  const writer = await writtenWhileAway(first.page, first.chat, note, first.errors)
  await addLine(writer, 'Ring the florist.')
  const cookies = await first.context.cookies()
  for (const theme of ['light', 'dark']) {
    for (const [width, viewport] of [['wide', DESKTOP], ['phone', PHONE]] as const) {
      const context = await browser.newContext({ viewport, screen: viewport, serviceWorkers: 'block' })
      await context.addCookies(cookies)
      await context.addInitScript((wanted) => {
        localStorage.setItem('hundredfold-onboarded', 'true')
        localStorage.setItem('hundredfold-theme', wanted)
      }, theme)
      const page = await context.newPage()
      await page.goto(`/notes/people/${note}`, { waitUntil: 'networkidle' })
      await ready(page)
      await openHistory(page)
      await change(page, /Release agent changed/).last().getByRole('button').first().click()
      await expect(change(page, /Release agent changed/).last()).toContainText('From the chat')
      await page.screenshot({ path: `${SHOTS}/history-list-${width}-${theme}.png` })
      await versions(page).first().click()
      await expect(version(page)).toContainText('Book the hall.')
      await page.screenshot({ path: `${SHOTS}/history-version-${width}-${theme}.png` })
      await context.close()
    }
  }
  await first.context.close()
})

// Last: it names the operator's account, which the journeys above are made without.
test('somebody the note is shared with sees it from the share on, and may only undo if they may edit', async ({ browser }) => {
  test.skip(process.env.HUNDREDFOLD_VERIFY_AUTH !== 'on', 'a second account needs sign-in: HUNDREDFOLD_VERIFY_AUTH=on')
  test.setTimeout(240_000)
  const device = await open(browser)
  const olive = await newAccount(browser, device.page, 'Olive Reed')
  // With the operator's account named, another owner reads only what is shared with them.
  await send(olive.page, 'PATCH', '/api/calendar/operator-account', { accountId: olive.id, confirm: true })
  const owner = olive.page
  const note = await newNote(owner, 'Picnic', 'Before the share.')
  const ada = await newAccount(browser, owner, 'Ada Fox', 'member')
  const share = (role: 'read' | 'edit') => send(owner, 'PUT', `/api/human-notes/${note}/people/${ada.id}`, { role })
  await share('edit')

  await ada.page.goto(`/notes/people/${note}`, { waitUntil: 'networkidle' })
  await ready(ada.page)
  await openHistory(ada.page)
  // What was written before the share is not listed, and nothing says there was any: only the note as it was then.
  await expect(panel(ada.page).locator('[data-change]')).toHaveCount(0)
  await expect(versions(ada.page)).toHaveCount(1)
  await expect(panel(ada.page)).not.toContainText(/before|since|shared|Olive|Operator/i)

  await addLine(ada.page, 'Ada brings bread.')
  await expect(change(ada.page, /You/)).toHaveCount(1)
  await expect(words(owner)).toContainText('Ada brings bread.')
  await openHistory(owner)
  const hers = change(owner, /Ada Fox changed/)
  await expect(hers).toHaveCount(1)
  await addLine(owner, 'Olive brings plums.')
  await expect(change(ada.page, /(Olive Reed|Operator) changed/)).toHaveCount(1)
  await expect(change(ada.page, /You/)).toHaveCount(1)

  await share('read')
  await ada.page.reload({ waitUntil: 'networkidle' })
  await openHistory(ada.page)
  await expect(change(ada.page, /changed/)).toHaveCount(2)
  // A row still opens to its lines, with nothing to press in it.
  await toggle(change(ada.page, /changed/).first()).click()
  await expect(change(ada.page, /changed/).first().getByRole('button')).toHaveCount(1)
  await versions(ada.page).last().click()
  await expect(version(ada.page)).toContainText('Before the share.')
  await expect(version(ada.page).getByRole('button', { name: /Restore/ })).toHaveCount(0)

  // The owner takes back the other one's change, and their own words stand.
  await hers.getByRole('button').first().click()
  await hers.getByRole('button', { name: 'Undo this change' }).click()
  await expect(hers).toContainText('The change was taken back.')
  await expect(words(owner)).not.toContainText('Ada brings bread.')
  await expect(words(owner)).toContainText('Olive brings plums.')

  if (SHOTS) {
    await share('edit')
    // So that the agent at the device's chat may write here too: the note is opened to agents, and Olive is who is behind it.
    await send(owner, 'PUT', `/api/human-notes/${note}/access`, { openToCompany: true })
    const db = registry()
    db.prepare('DELETE FROM session_note_people WHERE session_id = ?').run(device.chat)
    db.prepare('INSERT INTO session_note_people (session_id, person, at) VALUES (?, ?, ?)').run(device.chat, `user:${olive.id}`, new Date().toISOString())
    db.close()
    await ada.page.reload({ waitUntil: 'networkidle' })
    await ready(ada.page)
    employ(device.chat)
    const agent = await agentAt(device.chat, note)
    await agent.add('Print the posters.')
    await agent.add('Order the chairs.')
    agent.stop()
    await expect(words(ada.page)).toContainText('Order the chairs.')
    await addLine(ada.page, 'Ada brings cups.')
    await expect(words(owner)).toContainText('Ada brings cups.')
    await owner.reload({ waitUntil: 'networkidle' })
    await ready(owner)
    for (const [width, viewport] of [['wide', DESKTOP], ['phone', PHONE]] as const) {
      await owner.setViewportSize(viewport)
      await openHistory(owner)
      await owner.screenshot({ path: `${SHOTS}/history-people-${width}.png` })
      await toggle(change(owner, /Release agent changed 2 lines/)).click()
      await expect(line(owner, 'Order the chairs.')).toBeInViewport()
      await expect(change(owner, /Release agent changed 2 lines/)).toContainText('Undo these 2 changes')
      // What the note scrolls to it scrolls to smoothly.
      await owner.waitForTimeout(800)
      await owner.screenshot({ path: `${SHOTS}/history-people-open-${width}.png` })
      await panel(owner).getByRole('button', { name: 'Close history' }).click()
    }
  }
  await ada.context.close()
  await olive.context.close()
  await device.context.close()
})
