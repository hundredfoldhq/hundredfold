// Finding a person's note on a real gateway: a word that is only on a card of its canvas, from the Notes search box, from
// the command palette and by an agent; a result opening at its line, on the page or on the canvas; and no title kept by the
// browser. Every word is made up.
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, open, PHONE, sidebar } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const TITLE = 'Regatta plan'

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const field = (page: Page) => page.getByPlaceholder('Search Todos, chats, notes')
const stored = (page: Page) => page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage) + location.href)

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${THEME}-${page.viewportSize()!.width}.png` })
}

/** The first Escape clears the words and the next closes it; with no words, one does. */
async function closePalette(page: Page) {
  if (await field(page).inputValue()) await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(field(page)).toHaveCount(0)
}

async function palette(page: Page, words: string) {
  await page.keyboard.press('Control+k')
  await expect(field(page)).toBeVisible()
  await field(page).fill(words)
}

const send = (page: Page, method: string, url: string, body?: unknown) => page.evaluate(async ({ method, url, body }) => {
  const reply = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  if (!reply.ok) throw new Error(`${method} ${url}: ${reply.status}`)
  return reply.json()
}, { method, url, body })

/** The line is on the screen, which it is not when the note opens at its top. */
async function opensAt(page: Page, line: string) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await expect(tabOf(page).locator('affine-page-root').getByText(line)).toBeInViewport()
}

/** The canvas is shown, with the line of a card of its own in view and pointed at. */
async function opensAtCard(page: Page, line: string) {
  await expect(tabOf(page).getByRole('button', { name: 'Show as page' })).toBeVisible({ timeout: 30_000 })
  await expect(tabOf(page).locator('[data-note-found]')).toContainText(line, { timeout: 30_000 })
  await expect(tabOf(page).locator('[data-note-found]')).toBeInViewport()
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 8 })
  await page.mouse.up()
}

/** How long the editor is given to be ready for the next key. */
const READY = { timeout: 15_000 }

/** Waits for the editor to have the cursor at the end of the line with these words, "" being an empty one. */
async function cursorAtEndOf(page: Page, line: string, within = READY.timeout) {
  await expect.poll(() => page.evaluate(() => {
    type Line = { props: { text?: { length: number; toString(): string } } }
    type Host = Element & { std: { selection: { value: { type: string; from?: { blockId: string; index: number } }[] }; store: { getModelById(id: string): Line | null } } }
    const { selection, store } = (document.querySelector('[data-note-tab] editor-host') as Host).std
    const at = selection.value.find((one) => one.type === 'text')?.from
    const text = at ? store.getModelById(at.blockId)?.props.text : undefined
    return text && at!.index === text.length ? text.toString() : null
  }), { timeout: within }).toBe(line)
}

/** A shape drawn a long way from the note's cards, with a word typed in it. */
async function writeFarShape(page: Page, word: string) {
  const bar = tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar).toBeVisible()
  await page.waitForTimeout(1500)
  await bar.getByRole('button', { name: 'Move around' }).click()
  for (let swipe = 0; swipe < 4; swipe++) await drag(page, [1200, 750], [450, 300])
  await bar.getByRole('button', { name: 'Shape' }).click()
  await page.keyboard.press('Escape')
  await drag(page, [600, 450], [860, 590])
  await page.mouse.dblclick(730, 520)
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.isContentEditable)).toBe(true)
  await page.keyboard.type(word)
  await page.keyboard.press('Escape')
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  await tabOf(page).getByRole('button', { name: 'Show as page' }).click()
  await expect(bar).toHaveCount(0)
}

/** The shape is wholly inside what the canvas shows. */
const shapeInView = (page: Page) => page.evaluate(() => {
  type Root = Element & { gfx: { viewport: { viewportBounds: { x: number; y: number; w: number; h: number } }; surface: { elementModels: { type: string; xywh: string }[] } } }
  const root = document.querySelector('[data-note-tab] affine-edgeless-root') as unknown as Root | null
  const shape = root?.gfx.surface.elementModels.find((one) => one.type === 'shape')
  if (!root || !shape) return false
  const [x, y, w, h] = JSON.parse(shape.xywh) as [number, number, number, number]
  const shown = root.gfx.viewport.viewportBounds
  return x >= shown.x && y >= shown.y && x + w <= shown.x + shown.w && y + h <= shown.y + shown.h
})

/** A note of the person's with a line far down its page and a card on its canvas alone, written by an agent. */
async function regatta(page: Page, chat: string) {
  const id: string = (await send(page, 'POST', '/api/human-notes', { title: TITLE })).note.id
  const path = `people/${id}.md`

  const agent = noteTools(chat)
  await agent.start()
  const read = await agent.call('read_note', { path })
  expect(read.refused, read.text).toBe(false)
  const filler = Array.from({ length: 60 }, (_, line) => `Tide ${line + 1} is as the table says.`).join('\n\n')
  const saved = await agent.call('update_note', {
    path, expectedRevision: JSON.parse(read.text).note.revision,
    append: `Meet at the jetty.\n\n${filler}\n\nPack the thermos flask.\n\nLast, the kumquat jar.\n\n\`\`\`canvas\ncard a1: Borrow the marzipan buoys\n\`\`\``,
  })
  expect(saved.refused, saved.text).toBe(false)
  return { id, path, agent }
}

test('a word on a canvas card is found from all three places, and a result opens where the words are', async ({ browser }) => {
  test.setTimeout(240_000)
  const { page, chat, context, errors } = await open(browser, { person: true })
  const { id, path, agent } = await regatta(page, chat)

  // The Notes search box.
  await intoNotes(page)
  const box = sidebar(page).getByRole('searchbox', { name: 'Search all notes' })
  await box.fill('marzip')
  const found = sidebar(page).getByRole('link', { name: new RegExp(TITLE) })
  /** Presses the result of these words, once it is theirs and not the last search's. */
  const pick = async (words: string) => {
    await box.fill(words)
    await expect(found.locator('[data-note-snippet] mark').first()).toHaveText(words, { timeout: 30_000 })
    await found.click()
  }
  await expect(found.locator('[data-note-snippet] mark')).toHaveText('marzip')
  await shot(page, 'search-box')

  // The command palette.
  await palette(page, 'marzip')
  const result = page.getByTestId(`search-row-note:${id}`)
  await expect(result).toContainText('Your note')
  await shot(page, 'search-palette')
  await closePalette(page)

  // An agent that asks for people's notes.
  const asked = await agent.call('search_knowledge', { query: 'people: marzipan' })
  expect(asked.refused, asked.text).toBe(false)
  expect(asked.text).toContain(path)
  agent.stop()

  // A word the canvas alone has: the note opens as its canvas, at that card, from the palette and from the search box.
  await palette(page, 'marzip')
  await page.getByTestId(`search-row-note:${id}`).click()
  await opensAtCard(page, 'Borrow the marzipan buoys')
  await shot(page, 'search-opened-canvas')
  await page.reload({ waitUntil: 'networkidle' })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await intoNotes(page)
  await pick('marzip')
  await opensAtCard(page, 'Borrow the marzipan buoys')

  // A result opens at its line, from the palette and from the search box.
  await palette(page, 'thermos')
  await page.getByTestId(`search-row-note:${id}`).click()
  await opensAt(page, 'Pack the thermos flask.')
  await shot(page, 'search-opened')
  await page.reload({ waitUntil: 'networkidle' })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await intoNotes(page)
  await tabOf(page).locator('affine-page-root').getByText('Meet at the jetty.').scrollIntoViewIfNeeded()
  await pick('thermos')
  await opensAt(page, 'Pack the thermos flask.')

  // A shape's words, far from any card, with the note already open.
  await writeFarShape(page, 'periwinkle')
  await pick('periwinkle')
  await expect.poll(() => shapeInView(page), { timeout: 30_000 }).toBe(true)
  // And it stays there.
  await page.waitForTimeout(1500)
  expect(await shapeInView(page)).toBe(true)
  await shot(page, 'search-opened-shape')

  // A fold is passed over for a line that shows, and where every match is folded away the fold itself is gone to.
  await tabOf(page).getByRole('button', { name: 'Show as page' }).click()
  const words = tabOf(page).locator('affine-page-root')
  const first = words.getByText('Meet at the jetty.')
  const box1 = (await first.boundingBox())!
  // From the start of the line each time, so that the cursor moves however far the last try got.
  await expect(async () => {
    await first.click({ position: { x: 2, y: box1.height / 2 }, timeout: 2000 })
    await page.keyboard.press('End')
    await cursorAtEndOf(page, 'Meet at the jetty.', 2000)
  }).toPass(READY)
  await page.keyboard.press('Enter')
  await cursorAtEndOf(page, '')
  await page.keyboard.type('- ')
  await expect(words.locator('affine-list')).toHaveCount(1, READY)
  await cursorAtEndOf(page, '')
  await page.keyboard.type('Stores')
  await cursorAtEndOf(page, 'Stores')
  await page.keyboard.press('Enter')
  await cursorAtEndOf(page, '')
  await page.keyboard.press('Tab')
  const fold = words.locator('affine-list').filter({ hasText: 'Stores' }).first()
  await expect(fold.locator('affine-list')).toHaveCount(1, READY)
  await cursorAtEndOf(page, '')
  await page.keyboard.type('Persimmon and kumquat.')
  await fold.getByText('Stores').hover(READY)
  await fold.locator('.toggle-icon').first().click(READY)
  await expect(words.getByText('Persimmon and kumquat.')).toBeHidden()
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  await pick('kumquat')
  await opensAt(page, 'Last, the kumquat jar.')
  await expect(words.locator('[data-note-found]')).toContainText('Last, the kumquat jar.')
  await pick('Persimmon')
  await expect(words.locator('[data-note-found]').filter({ hasText: 'Stores' })).toBeInViewport({ timeout: 30_000 })
  await expect(words.getByText('Stores')).toBeInViewport()
  await expect(words.getByText('Persimmon and kumquat.')).toBeHidden()

  // The browser keeps the address and no title, and the palette asks for the title.
  expect(await stored(page)).not.toContain(TITLE)
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('option', { name: new RegExp(TITLE) })).toBeVisible()
  await closePalette(page)

  // A note deleted between two searches is in neither what is kept nor what is shown while the next answer is on its way.
  await box.fill('thermos')
  await expect(found).toBeVisible()
  await box.fill('')
  await send(page, 'DELETE', `/api/human-notes/${id}`)
  let answer = () => {}
  const held = new Promise<void>((resolve) => { answer = resolve })
  await page.route('**/api/notes?*', async (route) => { await held; await route.continue() })
  await page.route('**/api/human-notes?*', async (route) => { await held; await route.continue() })
  await box.fill('zebra')
  await page.waitForTimeout(1500)
  await expect(found).toHaveCount(0)
  expect(await sidebar(page).innerText()).not.toContain('thermos')
  answer()
  await page.unrouteAll({ behavior: 'wait' })
  await page.reload({ waitUntil: 'networkidle' })
  await page.keyboard.press('Control+k')
  await expect(field(page)).toBeVisible()
  await expect(page.getByRole('option', { name: new RegExp(TITLE) })).toHaveCount(0)
  expect(await stored(page)).not.toContain(TITLE)

  expect(errors).toEqual([])
  await context.close()
})

test('on a phone, Search… over a note finds it, and a result opens where the words are', async ({ browser }) => {
  test.setTimeout(240_000)
  const { page, chat, context, errors } = await open(browser, { viewport: PHONE, person: true })
  const { id, agent } = await regatta(page, chat)
  agent.stop()
  await page.goto(`/notes/people/${id}`, { waitUntil: 'networkidle' })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })

  /** From the one menu over the note, the result of these words. */
  const pick = async (words: string) => {
    await tabOf(page).getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: 'Search…' }).click()
    await field(page).fill(words)
    const result = page.getByTestId(`search-row-note:${id}`)
    await expect(result).toBeVisible({ timeout: 30_000 })
    // On a phone the words round the match are under the list.
    await expect(page.locator('mark').filter({ visible: true }).first()).toHaveText(words, { timeout: 30_000 })
    await shot(page, 'search-palette')
    await result.click()
  }

  await pick('thermos')
  await opensAt(page, 'Pack the thermos flask.')
  await shot(page, 'search-opened')
  // The canvas, which a phone only looks at.
  await pick('marzipan')
  await expect(tabOf(page).locator('[data-note-found]')).toContainText('Borrow the marzipan buoys', { timeout: 30_000 })
  await expect(tabOf(page).locator('[data-note-found]')).toBeInViewport()
  // Large enough to read, which the first view of this canvas is not: the card takes most of the width.
  await expect.poll(async () => (await tabOf(page).locator('[data-note-found]').boundingBox())?.width ?? 0).toBeGreaterThan(PHONE.width * 0.7)
  await shot(page, 'search-opened-canvas')

  expect(await stored(page)).not.toContain(TITLE)
  expect(errors).toEqual([])
  await context.close()
})
