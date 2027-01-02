// Links between notes on a real gateway: one writer links a note, renames it, deletes it, and shares it or not with a
// second account, whose open page follows. Every word and name is made up.
// With HUNDREDFOLD_VERIFY_AUTH=on the gateway asks for sign-in, which a second account needs.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { intoNotes, newOwnNote, sidebar } from '../notes-tabs/notes-app'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true }).last()
const words = (page: Page) => tabOf(page).locator('affine-page-root')
const links = (page: Page) => words(page).locator('[data-note-link]')
/** WebKit reports a request that a page load cut off as one refused by access control. */
const problems = (errors: string[]) => errors.filter((error) => !/^\S*\/api\/\S+ due to access control checks\.$/.test(error))
/** What the links read as, without the zero-width piece the caret counts each by. */
const linkWords = (page: Page) => expect.poll(async () => (await links(page).allTextContents()).map((said) => said.replace(/[\u200b\u200c]/g, '')))

const registry = () => {
  const db = new DatabaseSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'sessions', 'registry.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  return db
}

async function browserFor(browser: Browser, errors: string[]) {
  const context = await browser.newContext({ viewport: DESKTOP, serviceWorkers: 'block' })
  await context.addInitScript((theme) => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.setItem('hundredfold-chat-list-open', 'true')
    localStorage.setItem('hundredfold-theme', theme)
  }, THEME)
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  return page
}

/** Asked by the page itself, as the app asks. */
async function send(page: Page, method: string, url: string, body?: unknown): Promise<unknown> {
  const answered = await page.evaluate(async ([how, to, asked]) => {
    const reply = await fetch(to!, { method: how, headers: { 'content-type': 'application/json' }, body: asked })
    return { ok: reply.ok, status: reply.status, text: await reply.text() }
  }, [method, url, body === undefined ? undefined : JSON.stringify(body)] as const)
  expect(answered.ok, `${method} ${url}: ${answered.status} ${answered.text}`).toBe(true)
  return answered.text ? JSON.parse(answered.text) : undefined
}

/** An instance owner, made by an invitation and signed in on a browser of their own. */
async function newOwner(browser: Browser, inviter: Page, name: string, errors: string[]) {
  const email = `${name.split(' ')[0]!.toLowerCase()}@example.test`
  const invited = await send(inviter, 'POST', '/api/people/invites', { email, instanceRole: 'owner' }) as { link: string }
  const page = await browserFor(browser, errors)
  await page.goto('/', { waitUntil: 'networkidle' })
  await send(page, 'POST', '/api/auth/invites/accept', { token: invited.link.split('#')[1], displayName: name, password: 'made-up-for-a-test-1' })
  const db = registry()
  const id = (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string }).id
  db.close()
  await page.goto('/', { waitUntil: 'networkidle' })
  return { page, id }
}

/** The person whose gateway it is, paired as their own browser is. */
async function device(browser: Browser, errors: string[]) {
  const page = await browserFor(browser, errors)
  const home = process.env.HUNDREDFOLD_VERIFY_HOME!
  const said = execFileSync(process.execPath, [path.resolve('packages/hundredfold/dist/bin/hundredfold.js'), 'pair'], { env: { PATH: process.env.PATH, HOME: path.dirname(home), HUNDREDFOLD_HOME: home }, encoding: 'utf8' })
  const paired = await page.request.post('/api/auth/pair', { data: { code: /Code:\s*(\S+)/.exec(said)![1] } })
  expect(paired.ok(), `pairing answered ${paired.status()}`).toBe(true)
  await page.goto('/', { waitUntil: 'networkidle' })
  return page
}

async function intoApp(page: Page) {
  await page.goto('/', { waitUntil: 'networkidle' })
  await page.locator('nav[aria-label="Primary"]').getByRole('button', { name: 'Notes', exact: true }).click()
  await expect(sidebar(page)).toBeVisible()
}

async function ready(page: Page) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
}

async function saved(page: Page) {
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
}

const idOf = (page: Page) => new URL(page.url()).pathname.split('/').at(-1)!

async function newNote(page: Page, title: string, first: string): Promise<string> {
  await intoNotes(page)
  const before = page.url()
  await newOwnNote(page)
  // The press answers before the new note is in front, and the one before it is still ready.
  await expect.poll(() => page.url()).not.toBe(before)
  await expect(page.locator(`[data-note-tab="${idOf(page)}"]`)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type(title)
  await page.keyboard.press('Enter')
  await page.keyboard.type(first)
  await saved(page)
  return idOf(page)
}

async function openNote(page: Page, id: string) {
  await page.goto(`/notes/people/${id}`, { waitUntil: 'networkidle' })
  await ready(page)
}

/** Everything the gateway tells this reader of a note and of their list. */
async function told(page: Page, id: string): Promise<string> {
  const note = await send(page, 'GET', `/api/human-notes/${id}`)
  const list = await send(page, 'GET', '/api/human-notes')
  return JSON.stringify([note, list])
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

/** A field outside the note, which takes what a browser would give any other program: plain text. */
async function outside(page: Page) {
  await page.evaluate(() => {
    if (document.getElementById('outside')) return
    const field = document.createElement('textarea')
    field.id = 'outside'
    field.style.cssText = 'position:fixed;left:400px;bottom:8px;width:600px;height:80px;z-index:9999'
    document.body.append(field)
  })
  return page.locator('#outside')
}

/** What a paste outside the note gives now. */
async function clipboard(page: Page): Promise<string> {
  const field = await outside(page)
  await field.fill('')
  await field.focus()
  await page.keyboard.press('ControlOrMeta+v')
  return field.inputValue()
}

async function copied(page: Page, said: string): Promise<void> {
  const field = await outside(page)
  await field.fill(said)
  await field.selectText()
  await page.keyboard.press('ControlOrMeta+c')
}

const line = (page: Page, said: string) => words(page).locator('affine-paragraph').filter({ hasText: said }).last().locator('v-line').first()

/** The caret at the end of a line of the note, pressed to the right of its words so that no link is pressed. */
async function endOf(page: Page, said: string): Promise<void> {
  const at = line(page, said)
  const box = (await at.boundingBox())!
  await at.click({ position: { x: box.width - 4, y: box.height / 2 } })
  await page.keyboard.press('End')
}

test('a link is put in, opened, copied, dragged and pasted', async ({ browser, browserName }) => {
  test.skip(process.env.HUNDREDFOLD_VERIFY_AUTH !== 'on', 'runs with the journey below, which needs sign-in')
  test.setTimeout(240_000)
  const errors: string[] = []
  const writer = await device(browser, errors)
  await intoApp(writer)
  const target = await newNote(writer, 'Garden jobs', 'Beans.')
  for (let index = 0; index < 30; index++) await writer.keyboard.press('Enter')
  await writer.keyboard.type('Sweep the shed.')
  await saved(writer)
  const block = await words(writer).locator('affine-paragraph').filter({ hasText: 'Sweep the shed.' }).getAttribute('data-block-id')
  const source = await newNote(writer, 'Saturday', 'Start with ')
  const address = new URL(`/notes/people/${target}`, writer.url()).href

  // The `/` menu offers the note by its title.
  await writer.keyboard.type('/gard')
  await expect(writer.locator('affine-slash-menu').getByText('Garden jobs')).toBeVisible()
  await writer.keyboard.press('Enter')
  await linkWords(writer).toEqual(['Garden jobs'])
  await writer.keyboard.type(' today.')
  await saved(writer)

  // Shift and the arrows take it in as one character, from either side.
  const chosen = () => writer.evaluate(() => {
    const host = document.querySelector('editor-host') as unknown as { std: { selection: { value: { from?: { index: number; length: number } }[] } } }
    const { index, length } = host.std.selection.value[0]?.from ?? { index: -1, length: -1 }
    return [index, length]
  })
  const before = 'Start with '.length
  const arrows = async (key: string, times: number) => { for (let i = 0; i < times; i++) await writer.keyboard.press(key) }
  await writer.keyboard.press('Home')
  await arrows('ArrowRight', before - 1)
  await arrows('Shift+ArrowRight', 2)
  await expect.poll(chosen).toEqual([before - 1, 2])
  await arrows('Shift+ArrowRight', 1)
  await expect.poll(chosen).toEqual([before - 1, 3])
  await arrows('Shift+ArrowLeft', 2)
  await expect.poll(chosen).toEqual([before - 1, 1])
  await writer.keyboard.press('End')
  await arrows('ArrowLeft', ' today.'.length)
  await arrows('Shift+ArrowLeft', 2)
  await expect.poll(chosen).toEqual([before - 1, 2])

  // A selection made backwards with the mouse, from the end of the line to the link, takes it in and lets it out.
  const here = (await line(writer, 'today.').boundingBox())!
  const chip = (await links(writer).boundingBox())!
  await writer.mouse.move(here.x + here.width - 4, chip.y + chip.height / 2)
  await writer.mouse.down()
  await writer.mouse.move(chip.x + chip.width + 1, chip.y + chip.height / 2, { steps: 8 })
  await writer.mouse.up()
  await arrows('Shift+ArrowLeft', 1)
  await expect.poll(chosen).toEqual([before, ' today.'.length + 1])
  await arrows('Shift+ArrowRight', 1)
  await expect.poll(chosen).toEqual([before + 1, ' today.'.length])

  // Made backwards with the keys, it lets the link out again.
  await writer.keyboard.press('End')
  await arrows('Shift+ArrowLeft', ' today.'.length + 1)
  await expect.poll(chosen).toEqual([before, ' today.'.length + 1])
  await arrows('Shift+ArrowRight', 1)
  await expect.poll(chosen).toEqual([before + 1, ' today.'.length])

  // Chosen backwards, Cmd or Ctrl and Enter opens it.
  await writer.keyboard.press('End')
  await arrows('ArrowLeft', ' today.'.length)
  await arrows('Shift+ArrowLeft', 1)
  await expect.poll(chosen).toEqual([before, 1])
  await writer.keyboard.press('ControlOrMeta+Enter')
  await expect(writer).toHaveURL(new RegExp(`/notes/people/${target}$`))
  await openNote(writer, source)
  await endOf(writer, 'today.')

  // The arrows choose it as one thing, and Cmd or Ctrl and Enter opens it.
  await writer.keyboard.press('Home')
  // No faster than a key that is held down.
  for (let i = 0; i < before + 1; i++) {
    await writer.keyboard.press('ArrowRight')
    await writer.waitForTimeout(30)
  }
  await expect.poll(chosen).toEqual([before, 1])
  await writer.keyboard.press('ControlOrMeta+Enter')
  await expect(writer).toHaveURL(new RegExp(`/notes/people/${target}$`))
  await openNote(writer, source)

  // Copied as text it is the note's address, and never its title.
  await endOf(writer, 'today.')
  await writer.keyboard.press('Shift+Home')
  await writer.keyboard.press('ControlOrMeta+c')
  expect(await clipboard(writer)).toBe(`Start with ${address} today.`)

  // Dragged out, the same.
  await (await outside(writer)).fill('')
  await links(writer).dragTo(await outside(writer))
  await expect(writer.locator('#outside')).toHaveValue(address)
  await writer.evaluate(() => document.getElementById('outside')!.remove())

  // Backspace takes it whole, and undo brings it back.
  await endOf(writer, 'today.')
  for (let index = 0; index < ' today.'.length; index++) await writer.keyboard.press('ArrowLeft')
  await writer.keyboard.press('Backspace')
  await writer.keyboard.press('Backspace')
  await expect(links(writer)).toHaveCount(0)
  await writer.keyboard.press('ControlOrMeta+z')
  await linkWords(writer).toEqual(['Garden jobs'])
  await saved(writer)

  // An address pasted alone is a link; onto words it keeps them. Another instance's is an ordinary link.
  await copied(writer, address)
  await endOf(writer, 'today.')
  await writer.keyboard.press('Enter')
  await writer.keyboard.press('ControlOrMeta+v')
  await linkWords(writer).toEqual(['Garden jobs', 'Garden jobs'])
  await writer.keyboard.press('Enter')
  await writer.keyboard.type('the list')
  await writer.keyboard.press('Shift+Home')
  await writer.keyboard.press('ControlOrMeta+v')
  await expect(words(writer).locator('affine-link')).toHaveText(['the list'])
  await expect(links(writer)).toHaveCount(2)
  // Left out in WebKit, whose clipboard in the test container lists no types.
  if (browserName !== 'webkit') {
    await copied(writer, `https://elsewhere.example/notes/people/${target}`)
    await endOf(writer, 'the list')
    await writer.keyboard.press('Enter')
    await writer.keyboard.press('ControlOrMeta+v')
    await expect(words(writer).locator('affine-link')).toHaveCount(2)
    await expect(links(writer)).toHaveCount(2)
  }

  // A link to a block opens the note there.
  await copied(writer, `${address}#${block}`)
  await endOf(writer, 'the list')
  await writer.keyboard.press('Enter')
  await writer.keyboard.press('ControlOrMeta+v')
  await expect(links(writer)).toHaveCount(3)
  await saved(writer)
  await shot(writer, 'three')
  await links(writer).last().click()
  await expect(writer).toHaveURL(new RegExp(`/notes/people/${target}$`))
  await expect(words(writer).getByText('Sweep the shed.')).toBeInViewport()

  // In a table's cell.
  await newNote(writer, 'Rota', 'Who does what.')
  await writer.keyboard.press('Enter')
  await writer.keyboard.type('/table')
  await writer.keyboard.press('Enter')
  await words(writer).locator('affine-table rich-text').first().click()
  await writer.keyboard.type('[[gard')
  await expect(writer.getByText('Link to note', { exact: true })).toBeVisible()
  await writer.keyboard.press('Enter')
  await linkWords(writer).toEqual(['Garden jobs'])
  await saved(writer)
  await shot(writer, 'table')

  // On the canvas, in a card.
  await tabOf(writer).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(tabOf(writer).getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible()
  await expect(tabOf(writer).locator('[data-note-link]')).toHaveText(/Garden jobs/)
  await shot(writer, 'canvas')

  // With the usual key it opens beside.
  await openNote(writer, source)
  await links(writer).first().click({ modifiers: ['ControlOrMeta'] })
  await expect(writer.locator('[data-note-tab]').filter({ visible: true })).toHaveCount(2)
  await shot(writer, 'beside')

  expect(problems(errors)).toEqual([])
})

test('a link beside formatted words and other characters, and a search that finds no note', async ({ browser }) => {
  test.skip(process.env.HUNDREDFOLD_VERIFY_AUTH !== 'on', 'runs with the journey below, which needs sign-in')
  test.setTimeout(240_000)
  const errors: string[] = []
  const writer = await device(browser, errors)
  await intoApp(writer)
  const target = await newNote(writer, 'Shed rota', 'Mondays.')
  await newNote(writer, 'Sunday', 'see [[zzz')
  const lines = words(writer).locator('affine-paragraph')

  // Nothing matches: the list is gone, and the keys are the note's again.
  await expect(writer.locator('affine-linked-doc-popover')).toHaveCount(0)
  await writer.keyboard.press('ArrowLeft')
  await writer.keyboard.press('ArrowLeft')
  await writer.keyboard.press('ArrowLeft')
  await writer.keyboard.type('!')
  await expect(lines.first()).toContainText('see [[!zzz')
  await writer.keyboard.press('End')
  await writer.keyboard.press('Enter')
  await writer.keyboard.type('the list')
  await expect(lines).toHaveCount(2)

  // A link with words stays one link of words when each word is made bold by itself.
  await copied(writer, new URL(`/notes/people/${target}`, writer.url()).href)
  await endOf(writer, 'the list')
  await writer.keyboard.press('Shift+Home')
  await writer.keyboard.press('ControlOrMeta+v')
  await expect(words(writer).locator('affine-link')).toHaveText(['the list'])
  const select = async (from: number, count: number) => {
    await writer.keyboard.press('Home')
    for (let i = 0; i < from; i++) await writer.keyboard.press('ArrowRight')
    for (let i = 0; i < count; i++) await writer.keyboard.press('Shift+ArrowRight')
    await writer.keyboard.press('ControlOrMeta+b')
  }
  await endOf(writer, 'the list')
  await select(0, 3)
  await select(4, 4)
  await expect(words(writer).locator('affine-link')).toHaveText(['the', ' ', 'list'])
  await expect(links(writer)).toHaveCount(0)
  await saved(writer)

  // Shift and an arrow take the link in, and then the whole of an emoji beside it.
  await endOf(writer, 'the list')
  await writer.keyboard.press('Enter')
  await writer.keyboard.type('a [[shed')
  await expect(writer.getByText('Link to note', { exact: true })).toBeVisible()
  await writer.keyboard.press('Enter')
  await linkWords(writer).toEqual(['Shed rota'])
  await writer.keyboard.insertText('😀b')
  await writer.keyboard.press('Home')
  await writer.keyboard.press('ArrowRight')
  await writer.keyboard.press('ArrowRight')
  await writer.keyboard.press('Shift+ArrowRight')
  await writer.keyboard.press('Shift+ArrowRight')
  await expect.poll(() => writer.evaluate(() => {
    const host = document.querySelector('editor-host') as unknown as { std: { selection: { value: { from?: { index: number; length: number } }[] } } }
    const { index, length } = host.std.selection.value[0].from!
    return [index, length]
  })).toEqual([2, 3])

  // A pasted agents' note whose name has a dot leads to it, and to no website.
  await copied(writer, new URL('/notes/all/n/release-1.2', writer.url()).href)
  await endOf(writer, '😀b')
  await writer.keyboard.press('Enter')
  await writer.keyboard.press('ControlOrMeta+v')
  await expect(words(writer).locator('affine-link a').last()).toHaveAttribute('href', '/notes/all/n/release-1%2E2')
  await expect(words(writer).locator('affine-link').last()).toHaveText('release-1.2')
  await saved(writer)

  expect(problems(errors)).toEqual([])
})

test('a link shows the note’s title as it is now, to those who may open it', async ({ browser }) => {
  test.skip(process.env.HUNDREDFOLD_VERIFY_AUTH !== 'on', 'a second account needs sign-in: HUNDREDFOLD_VERIFY_AUTH=on')
  test.setTimeout(240_000)
  const errors: string[] = []
  const paired = await device(browser, errors)
  const olive = await newOwner(browser, paired, 'Olive Reed', errors)
  // With the operator's account named, another owner reads only what is shared with them.
  await send(olive.page, 'PATCH', '/api/calendar/operator-account', { accountId: olive.id, confirm: true })
  const writer = olive.page
  await intoApp(writer)
  const packing = await newNote(writer, 'Packing list', 'Tent, stove, map.')
  const trip = await newNote(writer, 'Weekend trip', 'See ')

  // Two brackets offer the notes, narrowed by what is typed.
  await writer.keyboard.type('[[pack')
  await expect(writer.getByText('Link to note', { exact: true })).toBeVisible()
  await shot(writer, 'picker')
  await writer.keyboard.press('Enter')
  await linkWords(writer).toEqual(['Packing list'])
  await writer.keyboard.type(' before Friday.')
  await expect(words(writer)).toContainText('before Friday.')
  await saved(writer)
  await shot(writer, 'written')

  // The note holds the address and no title.
  const document = await send(writer, 'GET', `/api/human-notes/${trip}`) as { markdown: string }
  expect(document.markdown).toContain(`See [](/notes/people/${packing} "note") before Friday.`)
  expect(document.markdown).not.toContain('Packing list')

  const ada = await newOwner(browser, writer, 'Ada Fox', errors)
  await send(writer, 'PUT', `/api/human-notes/${trip}/people/${ada.id}`, { role: 'read' })
  const reader = ada.page
  await intoApp(reader)
  await openNote(reader, trip)
  await linkWords(reader).toEqual(['Private note'])
  expect(await told(reader, trip)).not.toContain('Packing list')
  await shot(reader, 'private')

  // Shared, renamed and taken back, each followed by the page that is open.
  await send(writer, 'PUT', `/api/human-notes/${packing}/people/${ada.id}`, { role: 'read' })
  await linkWords(reader).toEqual(['Packing list'])
  await openNote(writer, packing)
  await tabOf(writer).getByRole('textbox', { name: 'Title' }).fill('Kit list')
  await tabOf(writer).getByRole('textbox', { name: 'Title' }).press('Enter')
  await saved(writer)
  await linkWords(reader).toEqual(['Kit list'])
  await send(writer, 'DELETE', `/api/human-notes/${packing}/people/${ada.id}`)
  await linkWords(reader).toEqual(['Private note'])
  expect(await told(reader, trip)).not.toContain('Kit list')

  // A press opens it. Deleted, it says so to its owner, who can restore it, and nothing to anybody else.
  await openNote(writer, trip)
  await linkWords(writer).toEqual(['Kit list'])
  await links(writer).click()
  await expect(writer).toHaveURL(new RegExp(`/notes/people/${packing}$`))
  await expect(tabOf(writer).getByRole('textbox', { name: 'Title' })).toHaveValue('Kit list')
  await send(writer, 'PUT', `/api/human-notes/${packing}/people/${ada.id}`, { role: 'read' })
  await linkWords(reader).toEqual(['Kit list'])
  await send(writer, 'DELETE', `/api/human-notes/${packing}`)
  await openNote(writer, trip)
  await linkWords(writer).toEqual(['Kit list · deleted'])
  await linkWords(reader).toEqual(['Private note'])
  await shot(writer, 'deleted')
  await links(writer).click()
  await writer.getByRole('button', { name: 'Restore' }).click()
  await expect(tabOf(writer).getByRole('textbox', { name: 'Title' })).toHaveValue('Kit list')
  await openNote(writer, trip)
  await linkWords(writer).toEqual(['Kit list'])

  expect(problems(errors)).toEqual([])
  if (SHOTS) {
    await writer.setViewportSize(PHONE)
    await openNote(writer, trip)
    await shot(writer, 'phone')
    await reader.setViewportSize(PHONE)
    await openNote(reader, trip)
    await shot(reader, 'phone-reader')
  }
})
