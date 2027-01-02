// What an agent changed, on a real gateway: an agent saves to a person's note through its own tools, and the page marks
// the lines and offers Show, Undo and Stop. Every word and name is made up.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, open, sidebar } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const words = (page: Page) => tabOf(page).locator('affine-page-root')
const notice = (page: Page) => tabOf(page).locator('[data-note-agent-notice]')

async function ready(page: Page) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${THEME}-${page.viewportSize()!.width}.png` })
}

/** The lines with a mark beside them, by their words. */
const marked = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.human-note [data-block-id]')]
  .filter((block) => getComputedStyle(block, '::before').width === '3px')
  .map((block) => block.querySelector('v-line')?.textContent ?? ''))

/** The sandbox chat the agent speaks from is given to an employee with a name and a picture. */
function employ(chat: string): void {
  const home = process.env.HUNDREDFOLD_VERIFY_HOME!
  const department = path.join(home, 'org', 'workshop')
  fs.mkdirSync(department, { recursive: true })
  fs.writeFileSync(path.join(department, 'department.yaml'), 'name: workshop\ndisplayName: Workshop\n')
  fs.writeFileSync(path.join(department, 'release-agent.yaml'), 'name: release-agent\ndisplayName: Release agent\ndepartment: workshop\nrank: employee\nengine: claude\nmodel: sonnet\nemoji: "🚢"\npersona: Made up for a test.\n')
  const db = new DatabaseSync(path.join(home, 'sessions', 'registry.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  db.prepare("UPDATE sessions SET employee = 'release-agent' WHERE id = ?").run(chat)
  db.close()
}

/** A chat of the sandbox's that has no employee. */
function anotherChat(than: string): string {
  const db = new DatabaseSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'sessions', 'registry.db'))
  const found = db.prepare('SELECT id FROM sessions WHERE id != ? AND employee IS NULL LIMIT 1').get(than) as { id: string }
  db.close()
  return found.id
}

// The other specs take their chats from the person's list. An employee's chat is not in it, and nor is one that has
// read a note this file has since given to another account.
test.afterEach(() => {
  const db = new DatabaseSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'sessions', 'registry.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec("UPDATE sessions SET employee = NULL WHERE employee = 'release-agent'")
  db.exec('DELETE FROM session_note_marks')
  db.close()
})

/** The note becomes another account's, shared with the person at the app. No route makes that here. */
function sharedNow(note: string, role: 'read' | 'edit'): void {
  const db = new DatabaseSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'sessions', 'registry.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  const at = '2026-01-01T00:00:00.000Z'
  db.prepare(`INSERT OR IGNORE INTO users (id, email, display_name, instance_role, status, created_at, created_by, updated_at)
    VALUES ('u1', 'ada@example.test', 'Ada Fox', 'member', 'active', ?, '@operator', ?)`).run(at, at)
  db.prepare("UPDATE human_notes SET owner = 'user:u1', locked = 0 WHERE id = ?").run(note)
  db.prepare("INSERT INTO human_note_people (note_id, person, role, since) VALUES (?, '@operator', ?, ?)").run(note, role, at)
  db.close()
}

/** The note is the person's own again, which is when the sandbox's chats may read and write it. */
function ownAgain(note: string): void {
  const db = new DatabaseSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'sessions', 'registry.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = '@operator'").run(note)
  db.prepare("UPDATE human_notes SET owner = '@operator' WHERE id = ?").run(note)
  db.close()
}

test('lines below the screen keep their marks until they have been looked at', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  employ(first.chat)
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await ready(page)
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Long list')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Start here.')
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  const address = new URL(page.url()).pathname
  const note = `people/${address.split('/').at(-1)}.md`
  const agent = noteTools(first.chat)
  await agent.start()
  const read = await agent.call('read_note', { path: note })
  const lines = Array.from({ length: 60 }, (_, index) => `Item ${index + 1}.`)
  const saved = await agent.call('update_note', { path: note, expectedRevision: JSON.parse(read.text).note.revision, append: lines.join('\n\n') })
  expect(saved.refused, saved.text).toBe(false)
  await expect(notice(page)).toContainText('changed 60 lines')
  await expect.poll(() => marked(page)).toHaveLength(60)
  // Those on the screen go; the ones below it do not, and nothing is remembered as seen.
  await expect.poll(async () => (await marked(page)).includes('Item 1.'), { timeout: 40_000 }).toBe(false)
  expect(await marked(page)).toContain('Item 60.')
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(notice(page)).toContainText('changed 60 lines')
  await expect.poll(() => marked(page)).toContain('Item 60.')
  agent.stop()
  await first.context.close()
})

test('what an agent changed is marked, shown, taken back, and the agent stopped', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await first.context.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), THEME)
  employ(first.chat)
  // The theme is read as the app starts.
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await ready(page)
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Launch list')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Book the hall.')
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  const address = new URL(page.url()).pathname
  const note = `people/${address.split('/').at(-1)}.md`

  const agent = noteTools(first.chat)
  await agent.start()
  const save = async (append: string) => {
    const read = await agent.call('read_note', { path: note })
    expect(read.refused, read.text).toBe(false)
    return agent.call('update_note', { path: note, expectedRevision: JSON.parse(read.text).note.revision, append })
  }
  const add = async (line: string) => {
    const saved = await save(line)
    expect(saved.refused, saved.text).toBe(false)
    await expect(words(page)).toContainText(line)
  }

  // While the note is open: one notice, which a second save updates.
  await expect(notice(page)).toHaveCount(0)
  await add('Print the posters.')
  await expect(notice(page)).toContainText('Release agent changed 1 line')
  await expect(tabOf(page).locator('[data-note-agent-said]')).toHaveText('Release agent changed 1 line')
  await add('Order the chairs.')
  await expect(notice(page)).toContainText('Release agent changed 2 lines')
  await expect(notice(page)).toHaveCount(1)
  await expect.poll(() => marked(page)).toEqual(['Print the posters.', 'Order the chairs.'])
  await shot(page, 'changes')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(notice(page)).toBeVisible()
  await shot(page, 'changes')
  await page.setViewportSize({ width: 1440, height: 900 })

  // Looked at for long enough, the marks go and the notice stays. Show puts them back.
  await ready(page)
  await expect.poll(() => marked(page)).toHaveLength(2)
  const from = Date.now()
  await expect.poll(() => marked(page), { timeout: 30_000 }).toEqual([])
  expect(Date.now() - from).toBeGreaterThan(15_000)
  await expect(notice(page)).toContainText('changed 2 lines')
  await notice(page).getByRole('button', { name: 'Show' }).click()
  await expect.poll(() => marked(page)).toHaveLength(2)

  // Closed, it does not come back.
  await notice(page).getByRole('button', { name: 'Close' }).click()
  await expect(notice(page)).toHaveCount(0)
  await expect.poll(() => marked(page)).toEqual([])
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(words(page)).toContainText('Order the chairs.')
  await page.waitForTimeout(1000)
  await expect(notice(page)).toHaveCount(0)

  // Saved while nobody has the note open, it is told on coming back.
  await page.goto('/', { waitUntil: 'networkidle' })
  for (const line of ['Ring the florist.', 'Hire the urn.']) expect((await save(line)).refused).toBe(false)
  await page.goto(address, { waitUntil: 'networkidle' })
  await ready(page)
  await expect(notice(page)).toContainText('Release agent changed 2 lines')

  // One undo takes back both, by the keyboard.
  await notice(page).getByRole('button', { name: 'Undo' }).focus()
  await page.keyboard.press('Enter')
  await expect(notice(page)).toContainText('All 2 changes were taken back.')
  await expect(words(page)).not.toContainText('Ring the florist.')
  await expect(words(page)).not.toContainText('Hire the urn.')
  await expect(words(page)).toContainText('Order the chairs.')
  await shot(page, 'changes-undone')
  // Saved to again with that still on screen: the new change is told of, not the old undo.
  await add('Air the room.')
  await expect(notice(page)).toContainText('Release agent changed 1 line')
  await expect(tabOf(page).locator('[data-note-agent-said]')).toHaveText('Release agent changed 1 line')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(notice(page)).toContainText('The change was taken back.')
  await notice(page).getByRole('button', { name: 'Close' }).click()

  // A refusal part way through several, with a version to go back to: the refusal is made up here, the version and the
  // restore are the gateway's.
  await add('Test the microphone.')
  await add('Label the keys.')
  const route = `/api/human-notes/${address.split('/').at(-1)}`
  const version = await page.evaluate(async (route) => (await (await fetch(`${route}/versions`)).json()).versions.at(-1).id as string, route)
  let undone = 0
  await page.route('**/api/human-notes/*/changes/*/undo', async (request) => {
    if (++undone !== 2) return request.continue()
    await request.fulfill({ status: 409, json: { error: 'This change is too big to take back at once. Restore the version from before it instead.', refused: 'large', version } })
  })
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(notice(page)).toContainText('Took back 1 of 2 changes.')
  await expect(words(page)).not.toContainText('Label the keys.')
  await expect(words(page)).toContainText('Test the microphone.')
  await shot(page, 'changes-refused')
  await page.unroute('**/api/human-notes/*/changes/*/undo')

  // A version that is not to be put back is said to be so, in the gateway's words, and can still be asked for.
  await page.route('**/api/human-notes/*/versions/*/restore', (request) =>
    request.fulfill({ status: 422, json: { code: 'version_too_large', error: 'This version is too large to put back.' } }))
  await notice(page).getByRole('button', { name: 'Restore the version from before it…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click()
  await expect(page.getByText('This version is too large to put back.').first()).toBeVisible()
  await shot(page, 'changes-restore-too-large')
  await page.unroute('**/api/human-notes/*/versions/*/restore')

  // The confirmation says what goes and from when, with Cancel under the keyboard. The restore can be taken back.
  const before = await words(page).locator('v-line').allTextContents()
  await notice(page).getByRole('button', { name: 'Restore the version from before it…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(/Everything written since .*\d{1,2}:\d{2}.*, by everybody, is taken out/)
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await shot(page, 'changes-restore-ask')
  await dialog.getByRole('button', { name: 'Restore' }).click()
  await expect(notice(page)).toContainText('The note was restored to how it was at')
  await expect(words(page)).not.toContainText('Test the microphone.')
  await shot(page, 'changes-restored')
  // Saved to after the restore, the agent is told of again, and the restore can still be taken back.
  await add('Sweep the floor.')
  await expect(notice(page)).toContainText('Release agent changed 1 line')
  await expect(notice(page).getByRole('button', { name: 'Undo' })).toBeVisible()
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await expect(notice(page)).toContainText('The change was taken back.')

  // A take-back of the restore that fails can be tried again.
  await page.route('**/api/human-notes/*/changes/*/undo', (request) => request.fulfill({ status: 503, json: { error: 'The note is busy. Try again.' } }))
  await notice(page).getByRole('button', { name: 'Take back the restore' }).click()
  await expect(notice(page)).toContainText('The restore was not taken back. The note is busy.')
  await page.unroute('**/api/human-notes/*/changes/*/undo')
  await notice(page).getByRole('button', { name: 'Take back the restore' }).click()
  await expect(notice(page)).toContainText('The restore was taken back.')
  await expect(tabOf(page).getByRole('textbox', { name: 'Title' })).toHaveValue('Launch list')
  await expect.poll(() => words(page).locator('v-line').allTextContents()).toEqual(before)

  // A take-back of a restore that is refused for good offers the version it names instead.
  await notice(page).getByRole('button', { name: 'Close' }).click()
  await add('One more.')
  await add('And another.')
  let asked = 0
  const tooBig = { status: 409, json: { error: 'This change is too big to take back at once. Restore the version from before it instead.', refused: 'large', version } }
  await page.route('**/api/human-notes/*/changes/*/undo', async (request) => (++asked === 1 ? request.continue() : request.fulfill(tooBig)))
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await notice(page).getByRole('button', { name: 'Restore the version from before it…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click()
  await notice(page).getByRole('button', { name: 'Take back the restore' }).click()
  await expect(notice(page)).toContainText('The restore was not taken back.')
  await expect(notice(page).getByRole('button', { name: 'Restore the version from before it…' })).toBeVisible()
  await expect(notice(page).getByRole('button', { name: 'Take back the restore' })).toHaveCount(0)
  await page.unroute('**/api/human-notes/*/changes/*/undo')
  await notice(page).getByRole('button', { name: 'Close' }).click()
  await add('Once more.')

  // Stopped, it cannot save here. Let back, it can.
  await notice(page).getByRole('button', { name: 'Stop Release agent' }).click()
  await expect(notice(page)).toContainText('It, and any agent it starts, is stopped in this note.')
  const held = await save('Never this.')
  expect(held.refused, held.text).toBe(true)
  await notice(page).getByRole('button', { name: 'Close' }).click()
  await tabOf(page).getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Let Release agent back' }).click()
  await expect.poll(() => page.evaluate(async (id) => (await (await fetch(`/api/human-notes/${id}`)).json()).stopped, address.split('/').at(-1)!)).toEqual([])
  await add('Fill the urn.')
  await expect(words(page)).not.toContainText('Never this.')
  await expect(notice(page)).toContainText('Release agent changed 1 line')

  // Locked, no agent saves to it, and what was changed before can still be taken back.
  await tabOf(page).getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: /Lock against/ }).click()
  await expect(tabOf(page)).toContainText('The company’s agents can read it')
  expect((await save('Never this either.')).refused).toBe(true)
  await expect(notice(page).getByRole('button', { name: 'Undo' })).toBeEnabled()

  // Somebody who can only read sees the marks, and has Show and close.
  sharedNow(address.split('/').at(-1)!, 'read')
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(notice(page)).toContainText('Release agent changed 1 line')
  await expect.poll(() => marked(page)).toEqual(['Fill the urn.'])
  await expect(notice(page).getByRole('button', { name: 'Show' })).toBeVisible()
  await expect(notice(page).getByRole('button', { name: 'Undo' })).toHaveCount(0)
  await expect(notice(page).getByRole('button', { name: /Stop|Let back/ })).toHaveCount(0)
  await shot(page, 'changes-reader')

  agent.stop()
  expect(first.errors).toEqual([])
  await first.context.close()
})

test('an editor who is not the owner stops agents without a name, and no named one, and lets them back', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  employ(first.chat)
  const other = anotherChat(first.chat)
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await ready(page)
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Shared list')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Start here.')
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  const id = new URL(page.url()).pathname.split('/').at(-1)!
  const agents = { named: noteTools(first.chat), unnamed: noteTools(other) }
  const save = async (who: keyof typeof agents, append: string) => {
    const read = await agents[who].call('read_note', { path: `people/${id}.md` })
    expect(read.refused, read.text).toBe(false)
    return (await agents[who].call('update_note', { path: `people/${id}.md`, expectedRevision: JSON.parse(read.text).note.revision, append })).refused
  }
  await agents.named.start()
  await agents.unnamed.start()
  expect(await save('unnamed', 'From no name.')).toBe(false)
  expect(await save('named', 'From the release agent.')).toBe(false)
  /** As an editor who is not the owner: what follows is pressed by one. */
  const asEditor = async () => {
    sharedNow(id, 'edit')
    await page.reload({ waitUntil: 'networkidle' })
    await ready(page)
    await expect(tabOf(page)).toContainText('Ada Fox')
  }

  await asEditor()
  const unnamed = tabOf(page).getByRole('region', { name: 'Changes by An agent' })
  await unnamed.getByRole('button', { name: 'Stop unnamed agents' }).click()
  await expect(unnamed).toContainText('Agents without a name, and any they start, are stopped in this note.')
  await shot(page, 'changes-unnamed')
  await page.setViewportSize({ width: 390, height: 844 })
  await ready(page)
  await expect(unnamed).toContainText('Agents without a name, and any they start, are stopped in this note.')
  await shot(page, 'changes-unnamed')
  await page.setViewportSize({ width: 1440, height: 900 })
  ownAgain(id)
  expect(await save('unnamed', 'Never this.')).toBe(true)
  expect(await save('named', 'Still welcome.')).toBe(false)

  await asEditor()
  await tabOf(page).getByRole('button', { name: 'More' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Show as canvas', 'Let unnamed agents back'])
  await page.getByRole('menuitem', { name: 'Let unnamed agents back' }).click()
  await expect(unnamed).not.toContainText('stopped')
  ownAgain(id)
  expect(await save('unnamed', 'Back again.')).toBe(false)
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(words(page)).toContainText('Back again.')
  await expect(words(page)).not.toContainText('Never this.')

  agents.named.stop()
  agents.unnamed.stop()
  await first.context.close()
})

test('what is typed at the end of a long note stays above the notices', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  employ(first.chat)
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await ready(page)
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Long hand')
  for (let line = 1; line <= 35; line++) {
    await page.keyboard.press('Enter')
    await page.keyboard.type(`Line ${line}.`)
  }
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  await page.setViewportSize({ width: 390, height: 844 })
  await ready(page)
  const id = new URL(page.url()).pathname.split('/').at(-1)!
  const agent = noteTools(first.chat)
  await agent.start()
  const append = async (line: string) => {
    const read = await agent.call('read_note', { path: `people/${id}.md` })
    const saved = await agent.call('update_note', { path: `people/${id}.md`, expectedRevision: JSON.parse(read.text).note.revision, append: line })
    expect(saved.refused, saved.text).toBe(false)
    await expect(words(page)).toContainText(line)
  }
  const line = (text: string) => words(page).locator('v-line').filter({ hasText: text })
  /** 'clear' where the line is on the screen with nothing over it, and otherwise what is there. */
  const uncovered = (text: string) => line(text).evaluate((element) => {
    const { left, top, height } = element.getBoundingClientRect()
    const at = document.elementFromPoint(left + 4, top + height / 2)
    return at && element.contains(at) ? 'clear' : `${at?.tagName} ${at?.className} at ${Math.round(top)} of ${window.innerHeight}`
  })

  // Typing at the end as the notice arrives, and on after it.
  await line('Line 35.').click()
  await page.keyboard.press('End')
  await append('From the agent.')
  await expect(notice(page)).toBeVisible()
  await page.keyboard.type(' And on.')
  await expect.poll(() => uncovered('Line 35. And on.')).toBe('clear')

  // A new line after the agent's, clicked to and typed.
  await line('From the agent.').click()
  // The editor takes the caret from the page a moment after the click.
  await expect.poll(() => line('From the agent.').evaluate((element) => element.contains(window.getSelection()?.anchorNode ?? null))).toBe(true)
  await page.waitForTimeout(500)
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Typed under it.')
  expect((await words(page).locator('v-line').allTextContents()).slice(-2)).toEqual(['From the agent.', 'Typed under it.'])
  await expect.poll(() => uncovered('Typed under it.')).toBe('clear')
  await expect.poll(() => uncovered('From the agent.')).toBe('clear')
  await shot(page, 'changes-end')

  agent.stop()
  await first.context.close()
})

test('on the canvas the notice is at the top, and Show goes to the card however far the view is from it', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await first.context.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), THEME)
  employ(first.chat)
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await ready(page)
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Stall plan')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Borrow a table.')
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  const id = new URL(page.url()).pathname.split('/').at(-1)!
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  const canvas = tabOf(page).locator('.affine-edgeless-viewport')
  await expect(canvas).toBeVisible()
  await page.waitForTimeout(1500)
  // The view goes a long way from the card.
  await tabOf(page).getByRole('button', { name: 'Move around' }).click()
  for (let swipe = 0; swipe < 3; swipe++) {
    await page.mouse.move(500, 300)
    await page.mouse.down()
    await page.mouse.move(1300, 780, { steps: 6 })
    await page.mouse.up()
  }
  const inView = () => canvas.evaluate((view) => {
    const line = [...view.querySelectorAll('v-line')].find((one) => one.textContent === 'Bring the jam.')?.getBoundingClientRect()
    const shown = view.getBoundingClientRect()
    return !!line?.height && line.top > shown.top && line.bottom < shown.bottom && line.right > shown.left && line.left < shown.right
  })

  const agent = noteTools(first.chat)
  await agent.start()
  const read = await agent.call('read_note', { path: `people/${id}.md` })
  const saved = await agent.call('update_note', { path: `people/${id}.md`, expectedRevision: JSON.parse(read.text).note.revision, append: 'Bring the jam.' })
  expect(saved.refused, saved.text).toBe(false)
  await expect(notice(page)).toContainText('Release agent changed 1 line')
  const [box, view] = [(await notice(page).boundingBox())!, (await canvas.boundingBox())!]
  expect(box.y - view.y).toBeLessThan(40)
  expect(await inView()).toBe(false)
  await shot(page, 'canvas-notice')
  await notice(page).getByRole('button', { name: 'Show' }).click()
  await expect.poll(inView).toBe(true)
  await expect.poll(() => marked(page)).toEqual(['Bring the jam.'])
  await shot(page, 'canvas-shown')
  agent.stop()
  await first.context.close()
})
