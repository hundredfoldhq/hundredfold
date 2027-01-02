// A person's note as a download on a real gateway: Export in More, on a desktop and on a phone, and what the zip holds
// once it is unpacked. Every word is made up.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, open, PHONE, sidebar } from '../notes-tabs/notes-app'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const TITLE = 'Orchard rota'
/** A picture with something to see: three made-up bands of colour. */
function picture(width = 240, height = 120): Buffer {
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
  const bands = [[142, 190, 230], [120, 170, 90], [150, 110, 70]]
  const rows = Array.from({ length: height }, (_, y) => [0, ...Array.from({ length: width }, () => bands[Math.floor((y * bands.length) / height)]!).flat()])
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.from(rows.flat()))), chunk('IEND', Buffer.alloc(0))])
}
const PICTURE = picture()

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })

const send = (page: Page, method: string, url: string, body?: unknown) => page.evaluate(async ({ method, url, body }) => {
  const reply = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  if (!reply.ok) throw new Error(`${method} ${url}: ${reply.status}`)
  return reply.json()
}, { method, url, body })

/** Made through the routes and the editor, as a person makes one: words, and a picture from their own machine. */
async function writeOrchard(page: Page): Promise<string> {
  const left = (await send(page, 'GET', '/api/human-notes')).notes as Array<{ id: string; title: string; role: string }>
  for (const note of left.filter((one) => one.title === TITLE)) {
    await send(page, 'DELETE', `/api/human-notes/${note.id}`)
    await send(page, 'DELETE', `/api/human-notes/${note.id}?forever=1`)
  }
  const id = (await send(page, 'POST', '/api/human-notes', { title: TITLE })).note.id as string
  await intoNotes(page)
  await sidebar(page).getByRole('link', { name: new RegExp(TITLE) }).click()
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).locator('affine-page-root affine-paragraph').last().click()
  await page.keyboard.type('Pick the pears before Friday.')
  await page.keyboard.press('Enter')
  // Listened for well before the press: asked for just ahead of it, the picker is sometimes open before anything is listening.
  const chosen = page.waitForEvent('filechooser')
  await page.keyboard.type('/image')
  // Enter takes whatever the menu has at that moment, so not before it has narrowed to the one.
  await expect(page.locator('affine-slash-menu icon-button')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await (await chosen).setFiles({ name: 'Pear tree.png', mimeType: 'image/png', buffer: PICTURE })
  await expect(tabOf(page).locator('affine-image img')).toBeVisible({ timeout: 30_000 })
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  return id
}

const unpacked = (zip: string, name: string): Buffer => execFileSync('unzip', ['-p', zip, name])

/** Presses Export in More, and unpacks what the browser saved. */
async function exports(page: Page, shot: string): Promise<void> {
  await tabOf(page).getByRole('button', { name: 'More' }).click()
  const item = page.getByRole('menuitem', { name: 'Export' })
  await expect(item).toBeVisible()
  expect((await page.getByRole('menuitem').allTextContents()).slice(-3)).toEqual(['Move to folder…', 'Export', 'Delete'])
  // The menu fades in.
  await page.waitForTimeout(500)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${shot}.png` })
  const saved = page.waitForEvent('download')
  await item.click()
  const download = await saved
  expect(download.suggestedFilename()).toBe(`${TITLE}.zip`)
  const zip = await download.path()
  const names = execFileSync('unzip', ['-Z1', zip]).toString().trim().split('\n').sort()
  expect(names).toEqual([`${TITLE}.md`, 'pictures/Pear-tree.png'])
  const words = unpacked(zip, `${TITLE}.md`).toString()
  expect(words).toContain(`# ${TITLE}`)
  expect(words).toContain('Pick the pears before Friday.')
  expect(words).toContain('](pictures/Pear-tree.png)')
  expect(unpacked(zip, 'pictures/Pear-tree.png').equals(PICTURE)).toBe(true)
  expect(readFileSync(zip).length).toBeGreaterThan(0)
}

test('an export that is refused or breaks off says so in the page, and saves nothing', async ({ browser }) => {
  const desktop = await open(browser, { person: true })
  await desktop.context.addInitScript(() => { delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker })
  await desktop.page.reload({ waitUntil: 'networkidle' })
  const { page } = desktop
  const id = await writeOrchard(page)
  const saved: string[] = []
  page.on('download', (download) => saved.push(download.suggestedFilename()))
  const item = page.getByRole('menuitem', { name: 'Export' })
  const more = () => tabOf(page).getByRole('button', { name: 'More' }).click()
  const answered = () => page.waitForResponse((reply) => reply.url().endsWith(`/${id}/export`))
  const said = page.getByText("Couldn't save this file")

  // The gateway starts the zip and then cannot read the picture, so the transfer stops part way.
  const stored = path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'human-notes', id, createHash('sha256').update(PICTURE).digest('hex'))
  const { mode } = statSync(stored)
  chmodSync(stored, 0)
  try {
    await more()
    const reply = answered()
    await item.click()
    expect((await reply).status()).toBe(200)
    await expect(said).toBeVisible()
    await page.waitForTimeout(500)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/export-broke-off.png` })
  } finally {
    chmodSync(stored, mode)
  }

  // Refused. The page takes Export away as soon as it hears a note is gone, so the gateway's answer is stood in for.
  await page.reload({ waitUntil: 'networkidle' })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await expect(said).toBeHidden()
  await page.route(`**/${id}/export`, (route) => route.fulfill({ status: 503, json: { error: 'Busy' } }))
  await more()
  const refusal = answered()
  await item.click()
  expect((await refusal).status()).toBe(503)
  await expect(said).toBeVisible()
  expect(saved).toEqual([])
  await desktop.context.close()
})

for (const theme of ['light', 'dark']) {
  test(`a note is exported with its picture, on a desktop and on a phone: ${theme}`, async ({ browser }) => {
    const desktop = await open(browser, { person: true })
    await desktop.context.addInitScript((name) => {
      localStorage.setItem('hundredfold-theme', name)
      // The editor asks for a picture through a picker no test can answer, where the browser has one: then an input.
      delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker
    }, theme)
    await desktop.page.reload({ waitUntil: 'networkidle' })
    const id = await writeOrchard(desktop.page)
    await exports(desktop.page, `export-desktop-${theme}`)
    expect(desktop.errors).toEqual([])
    await desktop.context.close()

    const phone = await open(browser, { viewport: PHONE, person: true })
    await phone.context.addInitScript((name) => localStorage.setItem('hundredfold-theme', name), theme)
    await phone.page.goto(`/notes/people/${id}`, { waitUntil: 'networkidle' })
    await expect(tabOf(phone.page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
    await exports(phone.page, `export-phone-${theme}`)
    expect(phone.errors).toEqual([])
    await phone.context.close()
  })
}
