// Copy to my notes on a real gateway: an agents' note seen as the copy will be, copied by one press, and opened in a tab
// of its own, on a desktop and on a phone. Every word is made up.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, open, PHONE, sidebar, writeNote } from '../notes-tabs/notes-app'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const TITLE = 'Cider press rota'
const FILE = 'product/cider.md'
const BODY = `Wash the crates before the first pressing.

| day | who |
| --- | --- |
| Monday | Ada |
| Friday | Rowan |

- [x] sharpen the blades
- [ ] order two barrels

> Nobody presses alone.

<div>Bring gloves</div>

![The yard](./pictures/yard.png)`

const onDisk = () => readFileSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'knowledge', FILE), 'utf8')
const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Copy to my notes' })

const send = (page: Page, method: string, url: string) => page.evaluate(async ({ method, url }) => {
  const reply = await fetch(url, { method })
  if (!reply.ok) throw new Error(`${method} ${url}: ${reply.status}`)
  return reply.json()
}, { method, url })

/** Each run starts with no note of the person's own, so that the first-note warning comes. */
async function clearOwn(page: Page): Promise<void> {
  const notes = (await send(page, 'GET', '/api/human-notes')).notes as Array<{ id: string; role: string }>
  for (const note of notes.filter((one) => one.role === 'owner')) {
    await send(page, 'DELETE', `/api/human-notes/${note.id}`)
    await send(page, 'DELETE', `/api/human-notes/${note.id}?forever=1`)
  }
}

async function shot(page: Page, name: string) {
  // The dialog fades in.
  await page.waitForTimeout(500)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function openAgentNote(page: Page): Promise<void> {
  await expect(page.getByRole('link', { name: new RegExp(TITLE) }).first()).toBeVisible()
  await page.getByRole('link', { name: new RegExp(TITLE) }).first().click()
  await expect(tabOf(page).locator('[data-note-file]')).toBeVisible()
}

const firstNoteWarning = (page: Page) => page.getByRole('dialog', { name: /agents can read and edit your notes/ })

/** Agrees to the first-note warning, which takes no press until it has been on the screen a moment. */
async function agree(page: Page, name?: string): Promise<void> {
  const warning = firstNoteWarning(page)
  await expect(warning).toBeVisible()
  await page.waitForTimeout(1000)
  if (name) await shot(page, `copy-warning-${name}`)
  await warning.getByRole('button', { name: 'Create note' }).click()
}

/** Presses Copy to my notes, reads the preview, and copies. */
async function copies(page: Page, name: string): Promise<void> {
  const was = onDisk()
  await tabOf(page).getByRole('button', { name: 'Copy to my notes' }).click()
  const preview = dialog(page).getByRole('region', { name: 'The note as it will look' })
  for (const words of [TITLE, 'Wash the crates before the first pressing.', 'Rowan', 'order two barrels', 'Nobody presses alone.', 'Bring gloves']) {
    await expect(preview).toContainText(words, { timeout: 30_000 })
  }
  await expect(dialog(page).getByRole('list', { name: 'What will look different' }).getByRole('listitem')).toHaveText([
    'A block of HTML is kept as code.', 'A picture that is a file on a computer is kept as text.',
  ])
  // Drawn as the note will draw it: a table's first row like the others.
  await expect(preview.getByRole('columnheader').first()).toHaveCSS('font-weight', '400')
  await shot(page, `copy-${name}`)
  await dialog(page).getByRole('button', { name: 'Copy' }).click()
  await agree(page, name)
  await expect(dialog(page)).toHaveCount(0, { timeout: 30_000 })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  const words = tabOf(page).locator('affine-page-root')
  await expect(words.getByText('Wash the crates before the first pressing.')).toBeVisible()
  await expect(words.getByText('order two barrels')).toBeVisible()
  await expect(page).toHaveURL(/\/notes\/people\//)
  expect(onDisk()).toBe(was)
  await shot(page, `copied-${name}`)
}

for (const theme of ['light', 'dark']) {
  test(`an agents' note is copied, on a desktop and on a phone: ${theme}`, async ({ browser }) => {
    writeNote(FILE, TITLE, BODY)
    const desktop = await open(browser, { person: true })
    await desktop.context.addInitScript((name) => localStorage.setItem('hundredfold-theme', name), theme)
    await desktop.page.reload({ waitUntil: 'networkidle' })
    await clearOwn(desktop.page)
    await desktop.page.reload({ waitUntil: 'networkidle' })
    await intoNotes(desktop.page)
    await openAgentNote(desktop.page)
    await expect(sidebar(desktop.page)).toBeVisible()
    await copies(desktop.page, `desktop-${theme}`)
    expect(desktop.errors).toEqual([])
    await clearOwn(desktop.page)
    await desktop.context.close()

    const phone = await open(browser, { viewport: PHONE, person: true })
    await phone.context.addInitScript((name) => localStorage.setItem('hundredfold-theme', name), theme)
    await phone.page.reload({ waitUntil: 'networkidle' })
    await openAgentNote(phone.page)
    await copies(phone.page, `phone-${theme}`)
    expect(phone.errors).toEqual([])
    await phone.context.close()
  })
}

test('a copy that is the first note of one\'s own warns first, and makes nothing until that is agreed to', async ({ browser }) => {
  writeNote(FILE, TITLE, BODY)
  const { page, context, errors } = await open(browser, { person: true })
  await clearOwn(page)
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await openAgentNote(page)
  const file = page.url()
  const own = async () => (await send(page, 'GET', '/api/human-notes')).notes.filter((note: { role: string }) => note.role === 'owner').length
  await tabOf(page).getByRole('button', { name: 'Copy to my notes' }).click()
  const copy = dialog(page).getByRole('button', { name: 'Copy' })
  await expect(copy).toBeEnabled({ timeout: 30_000 })
  await copy.click()
  await firstNoteWarning(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(firstNoteWarning(page)).toHaveCount(0)
  expect(await own()).toBe(0)
  await copy.click()
  await agree(page)
  await expect(dialog(page)).toHaveCount(0, { timeout: 30_000 })
  await expect(page).toHaveURL(/\/notes\/people\//)
  expect(await own()).toBe(1)

  // The next one is not the first, and is made at the press. The copy has the file's title, so back by its address.
  await page.goto(file, { waitUntil: 'networkidle' })
  await expect(tabOf(page).locator('[data-note-file]')).toBeVisible()
  await tabOf(page).getByRole('button', { name: 'Copy to my notes' }).click()
  await expect(copy).toBeEnabled({ timeout: 30_000 })
  await copy.click()
  await expect(dialog(page)).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(own).toBe(2)
  await expect(firstNoteWarning(page)).toHaveCount(0)
  expect(errors).toEqual([])
  await clearOwn(page)
  await context.close()
})

test('a file that changes after it was seen is shown again, and not copied unseen', async ({ browser }) => {
  writeNote(FILE, TITLE, BODY)
  const { page, context, errors } = await open(browser, { person: true })
  await clearOwn(page)
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await openAgentNote(page)
  await tabOf(page).getByRole('button', { name: 'Copy to my notes' }).click()
  const preview = dialog(page).getByRole('region', { name: 'The note as it will look' })
  await expect(preview).toContainText('Nobody presses alone.', { timeout: 30_000 })
  writeNote(FILE, TITLE, 'Only the barrels are left to order.')
  await dialog(page).getByRole('button', { name: 'Copy' }).click()
  await agree(page)
  await expect(dialog(page)).toContainText('The file has changed.')
  await expect(preview).toContainText('Only the barrels are left to order.', { timeout: 30_000 })
  expect((await send(page, 'GET', '/api/human-notes')).notes.filter((note: { role: string }) => note.role === 'owner')).toEqual([])
  expect(errors).toEqual([])
  await context.close()
})
