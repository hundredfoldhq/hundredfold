// Copy to my notes on a real gateway: an agents' note seen as the copy will be, copied by one press, and opened in a tab
// of its own, on a desktop and on a phone. Every word is made up.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { expect, test, type Browser, type Page } from '@playwright/test'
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

/** A picture with something to see: three made-up bands of colour. */
function picture(width = 240, height = 90): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const bands = [[200, 90, 70], [120, 170, 90], [150, 110, 70]]
  const rows = Array.from({ length: height }, (_, y) => [0, ...Array.from({ length: width }, () => bands[Math.floor((y * bands.length) / height)]!).flat()])
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.from(rows.flat()))), chunk('IEND', Buffer.alloc(0))])
}

/** Opens the agents' note as somebody with no note of their own, with the preview of its copy up. */
async function previews(browser: Browser, body: string | ((page: Page) => Promise<string>)) {
  const opened = await open(browser, { person: true })
  const { page } = opened
  writeNote(FILE, TITLE, typeof body === 'string' ? body : await body(page))
  await clearOwn(page)
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await openAgentNote(page)
  await tabOf(page).getByRole('button', { name: 'Copy to my notes' }).click()
  const preview = dialog(page).getByRole('region', { name: 'The note as it will look' })
  await expect(preview).toBeVisible({ timeout: 30_000 })
  return { ...opened, preview, copy: dialog(page).getByRole('button', { name: 'Copy', exact: true }) }
}

test('the preview shows the pictures the copy will hold', async ({ browser }) => {
  const { page, context, errors, preview } = await previews(browser, async (page) => {
    const { id } = await page.evaluate(async (content) => (await fetch('/api/files', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filename: 'yard.png', content }),
    })).json() as Promise<{ id: string }>, picture().toString('base64'))
    return `The yard in spring.\n\n![The red yard](/api/files/${id})`
  })
  const shown = preview.getByRole('img', { name: 'The red yard' })
  await expect.poll(() => shown.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(240)
  await shot(page, 'copy-picture')
  expect(errors).toEqual([])
  await context.close()
})

test('a second look that fails says why, and shows nothing as if it still stood', async ({ browser }) => {
  const { page, context, preview, copy } = await previews(browser, BODY)
  writeNote(FILE, TITLE, 'One more line.\n\n'.repeat(4_000))
  await copy.click()
  await agree(page)
  await expect(dialog(page)).toContainText('This note is too long to copy', { timeout: 30_000 })
  await expect(preview).toHaveCount(0)
  await expect(dialog(page)).not.toContainText('This is how it looks now.')
  await expect(copy).toBeDisabled()
  await context.close()
})

test('the dialog stays while the copy is made', async ({ browser }) => {
  const { page, context, errors, copy } = await previews(browser, BODY)
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/human-notes', async (route) => {
    if (route.request().method() === 'POST') await held
    await route.continue()
  })
  await copy.click()
  await agree(page)
  await expect(copy).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).getByRole('button', { name: 'Close' })).toHaveCount(0)
  release()
  await expect(dialog(page)).toHaveCount(0, { timeout: 30_000 })
  await expect(page).toHaveURL(/\/notes\/people\//)
  expect(errors).toEqual([])
  await clearOwn(page)
  await context.close()
})
