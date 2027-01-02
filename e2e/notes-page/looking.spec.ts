// Looking at a note changes nothing in it, on a real gateway. A card is as tall as its words are on this screen, and that
// is saved only along with a change the person made. Every word and name is made up.
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { intoNotes, newOwnNote, open } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const bar = (page: Page) => tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 8 })
  await page.mouse.up()
}

/** What the page sends of a note: every update, marked or not. */
function sentBy(page: Page): number[] {
  const sent: number[] = []
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
    const [frame, message] = payload as Buffer
    if (socket.url().includes('human-notes') && (frame === 1 || (frame === 0 && message === 2))) sent.push(frame)
  }))
  return sent
}

const history = (page: Page) => page.evaluate(async () => {
  const id = document.querySelector('[data-note-tab]')!.getAttribute('data-note-tab')
  return (await (await fetch(`/api/human-notes/${id}/changes`, { cache: 'no-store' })).json()) as { changes: unknown[] }
})

/** The height of the note's card: as stored in the document, as this page holds it, and as it is drawn. */
const card = (page: Page) => page.evaluate(() => {
  type Card = { xywh: string }
  const host = document.querySelector('[data-note-tab] editor-host')
  // Between the page and the canvas there is a moment with no editor.
  if (!host) return { stored: 0, held: 0, drawn: 0, left: 0 }
  const { store } = (host as unknown as {
    std: { store: { getModelsByFlavour(of: string): Card[]; spaceDoc: { getMap(name: string): { toJSON(): Record<string, Record<string, string>> } } } }
  }).std
  const stored = Object.values(store.spaceDoc.getMap('blocks').toJSON()).find((block) => block['sys:flavour'] === 'affine:note')!['prop:xywh']!
  const height = (xywh: string) => Math.round((JSON.parse(xywh) as number[])[3]!)
  const drawn = document.querySelector<HTMLElement>('[data-note-tab] [data-testid="edgeless-note-container"]')
  return { stored: height(stored), held: height(store.getModelsByFlavour('affine:note')[0]!.xywh), drawn: drawn?.offsetHeight ?? 0, left: Math.round((JSON.parse(stored) as number[])[0]!) }
})

/** The card here is as tall as it is drawn, whatever is stored. */
const fits = (page: Page) => expect.poll(async () => {
  const { held, drawn } = await card(page)
  return drawn > 0 && Math.abs(held - drawn) <= 1
}).toBe(true)

async function ready(page: Page) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
}

async function asCanvas(page: Page) {
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar(page)).toBeVisible()
}

async function asPage(page: Page) {
  await tabOf(page).getByRole('button', { name: 'Show as page' }).click()
  await expect(bar(page)).toHaveCount(0)
}

/** A note of the person's with a few lines, written on its page and never shown as a canvas. */
async function written(browser: Browser) {
  const first = await open(browser, { person: true })
  const page = first.page
  // The editor only logs much of what goes wrong inside it.
  // WebKit's word for a request cut off as its page is left is not one of them.
  page.on('pageerror', (error) => {
    if (!/^\S*\/api\/\S+ due to access control checks\.$/.test(error.message)) expect.soft(error.message, 'an error on the page').toBe('')
  })
  const sent = sentBy(page)
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await newOwnNote(page)
  await ready(page)
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Orchard')
  await page.keyboard.press('Enter')
  for (const line of ['Prune the apples in winter.', 'Net the cherries before they colour.', 'Thin the plums in June.', 'Pick the pears hard.']) {
    await page.keyboard.type(line)
    await page.keyboard.press('Enter')
  }
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  await page.waitForTimeout(1500)
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  return { ...first, sent }
}

/** Does something that only looks, and holds the page to having sent nothing and the history to being as it was. */
async function onlyLooks(page: Page, sent: number[], what: string, look: () => Promise<unknown>) {
  await page.waitForTimeout(1000)
  const before = await history(page)
  sent.length = 0
  await look()
  await page.waitForTimeout(2000)
  expect(sent, `sent on ${what}`).toEqual([])
  expect(await history(page), `history after ${what}`).toEqual(before)
}

/** From here on, what is changed on this screen is one step to undo, with no pause ending it. */
const oneStep = (page: Page) => page.evaluate(() => {
  const host = document.querySelector('[data-note-tab] editor-host')
  ;(host as unknown as { std: { store: { history: { undoManager: { captureTimeout: number } } } } }).std.store.history.undoManager.captureTimeout = 600_000
})

const otherLetters = '.human-note affine-paragraph { font-family: serif !important; font-size: 21px !important; line-height: 2 !important }'

test('opening and looking at a canvas writes nothing', async ({ browser }) => {
  test.setTimeout(180_000)
  const { page, context, sent } = await written(browser)
  await onlyLooks(page, sent, 'opening the canvas', async () => { await asCanvas(page); await fits(page) })
  // The card was stored shorter than its words are here, which is what there was to write.
  const opened = await card(page)
  expect(opened.held).toBeGreaterThan(opened.stored + 40)
  await onlyLooks(page, sent, 'the page and back', async () => { await asPage(page); await asCanvas(page); await fits(page) })
  await onlyLooks(page, sent, 'a narrower window', async () => { await page.setViewportSize({ width: 1200, height: 700 }); await fits(page) })
  // So narrow that the app lays itself out again, which leaves the note on its page.
  await onlyLooks(page, sent, 'the narrow layout', async () => {
    await page.setViewportSize({ width: 700, height: 800 })
    await ready(page)
    await page.waitForTimeout(1000)
    if (!await bar(page).isVisible()) await asCanvas(page)
    await fits(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await ready(page)
    await page.waitForTimeout(1000)
    if (!await bar(page).isVisible()) await asCanvas(page)
    await fits(page)
  })
  await onlyLooks(page, sent, 'zooming', async () => {
    await bar(page).getByRole('button', { name: 'Zoom in' }).click()
    await bar(page).getByRole('button', { name: 'Fit everything' }).click()
    await fits(page)
  })
  // Other letters, coming late: as with another browser's fonts, or something in the card that takes a while to load.
  await onlyLooks(page, sent, 'other letters', async () => {
    const short = (await card(page)).drawn
    await page.addStyleTag({ content: otherLetters })
    await expect.poll(async () => (await card(page)).drawn).toBeGreaterThan(short + 40)
    await fits(page)
  })
  expect((await card(page)).stored).toBe(opened.stored)

  // A phone, where the canvas is only for looking at.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })
  await phone.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const small = await phone.newPage()
  const sentSmall = sentBy(small)
  await small.goto(page.url(), { waitUntil: 'networkidle' })
  await ready(small)
  await onlyLooks(small, sentSmall, 'a phone', async () => { await asCanvas(small); await fits(small) })
  await phone.close()
  await context.close()
})

test('a card an agent has just changed, and a reader who may not edit', async ({ browser }) => {
  test.setTimeout(180_000)
  const { page, context, sent, chat } = await written(browser)
  await asCanvas(page)
  await fits(page)
  const note = await tabOf(page).getAttribute('data-note-tab')
  const short = (await card(page)).held
  const agent = noteTools(chat)
  await agent.start()
  const file = `people/${page.url().split('/').at(-1)}.md`
  const read = await agent.call('read_note', { path: file })
  const saved = await agent.call('update_note', { path: file, expectedRevision: JSON.parse(read.text).note.revision, append: 'Store the apples cold.\n\nSpray the peaches.' })
  expect(saved.refused, saved.text).toBe(false)
  agent.stop()
  await expect.poll(async () => (await card(page)).held).toBeGreaterThan(short)
  await onlyLooks(page, sent, 'an agent’s change', () => fits(page))

  // The note becomes another's, and this person may only read it. No route makes that here.
  const registry = () => {
    const db = new DatabaseSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'sessions', 'registry.db'))
    db.exec('PRAGMA busy_timeout = 5000')
    return db
  }
  const db = registry()
  const owner = String(db.prepare('SELECT owner FROM human_notes WHERE id = ?').get(note)!.owner)
  const at = '2026-01-01T00:00:00.000Z'
  db.prepare(`INSERT OR IGNORE INTO users (id, email, display_name, instance_role, status, created_at, created_by, updated_at)
    VALUES ('u1', 'ada@example.test', 'Ada Fox', 'member', 'active', ?, '@operator', ?)`).run(at, at)
  db.prepare("UPDATE human_notes SET owner = 'user:u1' WHERE id = ?").run(note)
  db.prepare("INSERT INTO human_note_people (note_id, person, role, since) VALUES (?, '@operator', 'read', ?)").run(note, at)
  db.close()
  try {
    await page.reload({ waitUntil: 'networkidle' })
    await ready(page)
    await onlyLooks(page, sent, 'a reader’s canvas', async () => { await asCanvas(page); await fits(page) })
  } finally {
    // Put back: the gateway outlives this file, and another account on it changes who a note can be shared with.
    const after = registry()
    after.prepare('DELETE FROM human_note_people WHERE note_id = ?').run(note)
    after.prepare('UPDATE human_notes SET owner = ? WHERE id = ?').run(owner, note)
    after.prepare("DELETE FROM users WHERE id = 'u1'").run()
    after.close()
  }
  await context.close()
})

test('the height is saved with what the person does to the card', async ({ browser }) => {
  test.setTimeout(180_000)
  const { page, context, sent } = await written(browser)
  const other = await context.newPage()
  await other.goto(page.url(), { waitUntil: 'networkidle' })
  await ready(other)
  await asCanvas(page)
  await asCanvas(other)
  await fits(page)
  await fits(other)
  const opened = await card(page)

  // Moved on one screen: its height goes with it, and the other screen has both.
  const drawn = tabOf(other).locator('affine-edgeless-note')
  const box = (await drawn.boundingBox())!
  await other.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await other.waitForTimeout(700)
  for (let press = 0; press < 3; press++) await other.keyboard.press('Shift+ArrowRight')
  await expect.poll(async () => (await card(page)).left).toBeGreaterThan(opened.left)
  await fits(page)
  expect((await card(page)).stored).toBe(opened.held)

  // Typed into: saved as tall as it then is.
  await onlyLooks(page, sent, 'another’s move', () => fits(page))
  const here = (await tabOf(page).getByText('Pick the pears hard.').boundingBox())!
  await page.mouse.dblclick(here.x + here.width - 2, here.y + here.height / 2)
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.isContentEditable)).toBe(true)
  await page.keyboard.press('End')
  // The new line and its words are to be one step, however long this machine takes between them: a pause
  // starts another step, and what is left of an unfinished one keeps its height, rightly.
  await oneStep(page)
  await page.keyboard.press('Enter')
  await page.keyboard.type('Bring in the quinces.')
  await page.keyboard.press('Escape')
  await page.mouse.click(1300, 780)
  await expect.poll(async () => {
    const now = await card(page)
    return now.stored > opened.held && Math.abs(now.stored - now.drawn) <= 1
  }).toBe(true)
  await bar(page).getByRole('button', { name: 'Undo' }).click()
  await expect(tabOf(page).getByText('Bring in the quinces.')).toHaveCount(0)
  await expect.poll(async () => (await card(page)).stored).toBe(opened.held)
  await fits(page)
  await context.close()
})

test('a card made or dragged goes as one marked update, height and all', async ({ browser }) => {
  test.setTimeout(180_000)
  const { page, context, sent } = await written(browser)
  await asCanvas(page)
  await fits(page)
  await page.waitForTimeout(1000)
  const before = await card(page)
  const undo = bar(page).getByRole('button', { name: 'Undo' })

  sent.length = 0
  await page.mouse.dblclick(520, 680)
  await expect(tabOf(page).locator('affine-edgeless-note')).toHaveCount(2)
  await page.waitForTimeout(2000)
  expect(sent, 'a card made').toEqual([1])
  await page.keyboard.press('Escape')
  await page.mouse.click(1300, 780)
  await page.waitForTimeout(1000)
  expect(sent, 'a card left').toEqual([1])
  await undo.click()
  await expect(tabOf(page).locator('affine-edgeless-note')).toHaveCount(1)

  // Dragged with the mouse: the height it has here is saved with its new place, and both go back at once.
  await page.waitForTimeout(1000)
  const box = (await tabOf(page).locator('affine-edgeless-note').boundingBox())!
  sent.length = 0
  await drag(page, [box.x + box.width / 2, box.y + box.height / 2], [box.x + box.width / 2 + 90, box.y + box.height / 2 + 30])
  await expect.poll(async () => (await card(page)).left).toBeGreaterThan(before.left)
  await page.waitForTimeout(1500)
  expect(sent, 'a card dragged').toEqual([1])
  expect((await card(page)).stored).toBe(before.held)
  await undo.click()
  await expect.poll(async () => card(page)).toMatchObject({ left: before.left, stored: before.stored })
  await fits(page)
  await context.close()
})

/** Opens the card at the end of a line of it, ready for keys. */
async function edit(page: Page, line: string) {
  const here = (await tabOf(page).getByText(line).boundingBox())!
  await page.mouse.dblclick(here.x + here.width - 2, here.y + here.height / 2)
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.isContentEditable)).toBe(true)
  await page.keyboard.press('End')
}

const added = async (page: Page) => (await tabOf(page).getByText('Bring in the quinces.').count()) > 0

test('undo and redo while still in the card each do one thing', async ({ browser }) => {
  test.setTimeout(180_000)
  const { page, context } = await written(browser)
  await asCanvas(page)
  await fits(page)
  await edit(page, 'Pick the pears hard.')
  await page.waitForTimeout(1000)
  const before = (await card(page)).stored
  await page.keyboard.press('Enter')
  await page.keyboard.type('Bring in the quinces.')
  await page.waitForTimeout(1000)
  const typed = (await card(page)).stored
  expect(typed).toBeGreaterThan(before)
  for (const round of [1, 2]) {
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => added(page), `undo ${round}`).toBe(false)
    await expect.poll(async () => (await card(page)).stored, `undo ${round}`).toBe(before)
    await page.waitForTimeout(700)
    await page.keyboard.press('ControlOrMeta+Shift+Z')
    await expect.poll(() => added(page), `redo ${round}`).toBe(true)
    await expect.poll(async () => (await card(page)).stored, `redo ${round}`).toBe(typed)
    await page.waitForTimeout(700)
  }
  await context.close()
})

test('two people with different letters add to one card, and then nothing more is sent', async ({ browser }) => {
  test.setTimeout(180_000)
  const { page, context, sent } = await written(browser)
  const other = await context.newPage()
  const sentOther = sentBy(other)
  await other.goto(page.url(), { waitUntil: 'networkidle' })
  await ready(other)
  await other.addStyleTag({ content: otherLetters })
  await asCanvas(page)
  await asCanvas(other)
  await fits(page)
  await fits(other)
  await edit(page, 'Pick the pears hard.')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Bring in the quinces.')
  await edit(other, 'Thin the plums in June.')
  await other.keyboard.press('Enter')
  await other.keyboard.type('Then the damsons.')
  await page.waitForTimeout(3000)
  sent.length = 0
  sentOther.length = 0
  await page.waitForTimeout(4000)
  expect([sent, sentOther]).toEqual([[], []])
  await context.close()
})

test('what resizes a card after the typing in it is not saved as the typist’s', async ({ browser }) => {
  test.setTimeout(180_000)
  const { page, context, sent } = await written(browser)
  const other = await context.newPage()
  await other.goto(page.url(), { waitUntil: 'networkidle' })
  await ready(other)
  await asCanvas(page)
  await asCanvas(other)
  await fits(page)
  await edit(page, 'Pick the pears hard.')
  // A key that changes no height leaves nothing open.
  await page.keyboard.type(' Soon.')
  await page.waitForTimeout(1500)
  // Their line goes into the history as theirs, and this page, which only shows it, sends nothing.
  sent.length = 0
  await edit(other, 'Thin the plums in June.')
  await other.keyboard.press('Enter')
  await other.keyboard.type('Then the damsons.')
  await expect(tabOf(page).getByText('Then the damsons.')).toBeVisible()
  await fits(page)
  await page.waitForTimeout(2000)
  expect(sent, 'sent on another’s line').toEqual([])
  await onlyLooks(page, sent, 'letters arriving late', async () => {
    const short = (await card(page)).drawn
    await page.addStyleTag({ content: otherLetters })
    await expect.poll(async () => (await card(page)).drawn).toBeGreaterThan(short + 40)
  })
  await context.close()
})

/**
 * Holds back the frame after each change made on this screen, as a slow machine does, so that what is measured
 * in it is written long after the change. Zero lets go.
 */
const slow = (page: Page, ms: number) => page.evaluate((ms) => {
  const held = window as unknown as { slow?: number }
  const first = held.slow === undefined
  held.slow = ms
  if (!first) return
  const host = document.querySelector('[data-note-tab] editor-host')
  const { store } = (host as unknown as { std: { store: { spaceDoc: { on(name: 'afterTransaction', run: (change: { local: boolean }) => void): void } } } }).std
  store.spaceDoc.on('afterTransaction', (change) => {
    if (!change.local || !held.slow) return
    requestAnimationFrame(() => {
      const until = performance.now() + held.slow!
      while (performance.now() < until) { /* the frame waits */ }
    })
  })
}, ms)

test('one Undo takes back a change and the height it gave a card, however late that is written', async ({ browser, browserName }) => {
  test.setTimeout(240_000)
  const { page, context } = await written(browser)
  await asCanvas(page)
  await fits(page)
  const cards = tabOf(page).locator('affine-edgeless-note')
  const button = (name: 'Undo' | 'Redo') => bar(page).getByRole('button', { name })

  /** Makes a change with frames held back, then holds one Undo and one Redo to taking the whole of it. */
  async function oneEach(what: string, change: () => Promise<unknown>, there: () => Promise<boolean>, saved: 'taller' | 'as it was' = 'taller') {
    // Longer than a step lasts, so that the change is a step of its own.
    await page.waitForTimeout(1000)
    const before = await card(page)
    await slow(page, 800)
    await change()
    if (saved === 'taller') await expect.poll(async () => (await card(page)).stored, what).toBeGreaterThan(before.stored)
    await page.waitForTimeout(1500)
    await slow(page, 0)
    const after = await card(page)
    expect(await there(), what).toBe(true)
    await button('Undo').click()
    await expect.poll(there, `one Undo after ${what}`).toBe(false)
    await expect.poll(async () => (await card(page)).stored, `one Undo after ${what}`).toBe(before.stored)
    await button('Redo').click()
    await expect.poll(there, `one Redo after ${what}`).toBe(true)
    await expect.poll(async () => (await card(page)).stored, `one Redo after ${what}`).toBe(after.stored)
  }

  // Saved as tall as it is drawn here, to start from.
  await edit(page, 'Pick the pears hard.')
  await page.keyboard.type(' Then rest.')
  await page.waitForTimeout(1000)

  const paragraphs = tabOf(page).locator('affine-edgeless-note affine-paragraph')
  let lines = await paragraphs.count()
  await oneEach('Enter', () => page.keyboard.press('Enter'), async () => (await paragraphs.count()) > lines)

  // Headless WebKit on Linux pastes nothing from the keyboard.
  if (browserName !== 'webkit') {
    // A few lines on the clipboard, copied from a plain box, where a copy is done as soon as it is pressed.
    await page.evaluate(() => {
      const box = document.body.appendChild(document.createElement('textarea'))
      box.value = 'Lift the leeks.\nStore the squash.\nDry the beans.'
      box.select()
    })
    await page.keyboard.press('ControlOrMeta+c')
    await page.evaluate(() => document.body.lastElementChild!.remove())
    // The buttons took the keyboard: the card is left and opened again.
    await page.keyboard.press('Escape')
    await page.mouse.click(1300, 780)
    await page.waitForTimeout(1000)
    await edit(page, 'Pick the pears hard. Then rest.')
    const many = await paragraphs.count()
    await oneEach('a paste', () => page.keyboard.press('ControlOrMeta+v'), async () => (await paragraphs.count()) > many)
  }

  await page.keyboard.press('Escape')
  await page.mouse.click(1300, 780)

  // Dragged narrower by its side, which makes its words take more lines. The drag writes the card's box itself,
  // and the height the words then need waits for the next keystroke, so nothing of it is written late.
  const box = (await cards.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(tabOf(page).locator('edgeless-selected-rect .handle').first()).toBeVisible()
  const width = async () => Math.round((await cards.boundingBox())!.width)
  const wide = await width()
  await oneEach('a drag of its side', () => drag(page, [box.x + box.width - 1, box.y + box.height / 2], [box.x + box.width / 3, box.y + box.height / 2]), async () => (await width()) < wide - 40, 'as it was')
  await page.mouse.click(1300, 780)

  // A card made, typed in at once.
  await page.waitForTimeout(1000)
  await slow(page, 800)
  await page.mouse.dblclick(520, 680)
  await expect(cards).toHaveCount(2)
  await page.waitForTimeout(2000)
  await slow(page, 0)
  await page.keyboard.press('Escape')
  await page.mouse.click(1300, 780)
  await button('Undo').click()
  await expect(cards, 'one Undo after a card made').toHaveCount(1)
  await button('Redo').click()
  await expect(cards, 'one Redo after a card made').toHaveCount(2)
  await context.close()
})
