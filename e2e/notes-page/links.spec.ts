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
/** What the links read as, without the zero-width piece the caret counts each by. */
const linkWords = (page: Page) => expect.poll(async () => (await links(page).allTextContents()).map((said) => said.replace(/\u200c/g, '')))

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

  expect(errors).toEqual([])
  if (SHOTS) {
    await writer.setViewportSize(PHONE)
    await openNote(writer, trip)
    await shot(writer, 'phone')
    await reader.setViewportSize(PHONE)
    await openNote(reader, trip)
    await shot(reader, 'phone-reader')
  }
})
