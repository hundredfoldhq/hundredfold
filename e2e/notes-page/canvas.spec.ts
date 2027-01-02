// The canvas of a note, on a real gateway. Every word is made up.
import { expect, test, type Browser, type Page } from '@playwright/test'
import { drag as dragTab, intoNotes, open, pane, sidebar } from '../notes-tabs/notes-app'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const bar = (page: Page) => tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })
const over = (page: Page) => page.locator('editor-toolbar').filter({ visible: true })

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 8 })
  await page.mouse.up()
}

for (const theme of ['dark', 'light']) {
  test(`the canvas bar and the bar over a selection, ${theme}`, async ({ browser }) => {
    test.setTimeout(240_000)
    const first = await open(browser, { person: true })
    const page = first.page
    await first.context.addInitScript((name) => localStorage.setItem('hundredfold-theme', name), theme)
    await page.reload({ waitUntil: 'networkidle' })
    await intoNotes(page)
    await sidebar(page).getByRole('button', { name: 'New note' }).click()
    await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
    await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
    await page.keyboard.type('Garden plan')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Beds along the south wall.')
    await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
    await expect(bar(page)).toBeVisible()
    await expect(bar(page).getByRole('button', { name: 'Undo' })).toBeVisible()

    const place = async () => (await bar(page).boundingBox())!
    const still = await place()
    await bar(page).getByRole('button', { name: 'Shape' }).click()
    await expect(page.getByRole('button', { name: 'Ellipse' })).toBeVisible()
    expect(await place()).toEqual(still)
    await shot(page, `menu-shape-${theme}`)
    await page.getByRole('dialog').getByRole('button', { name: 'Blue' }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Ellipse' })).toHaveCount(0)
    await page.mouse.move(420, 520)
    await shot(page, `preview-${theme}`)
    await drag(page, [420, 520], [600, 620])
    await expect(bar(page).getByRole('button', { name: 'Undo' })).toBeEnabled()
    await bar(page).getByRole('button', { name: 'Arrow' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Yellow' }).click()
    await page.keyboard.press('Escape')
    await drag(page, [660, 560], [860, 520])
    await bar(page).getByRole('button', { name: 'Pen' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Green' }).click()
    await page.keyboard.press('Escape')
    await drag(page, [900, 600], [1000, 540])
    await bar(page).getByRole('button', { name: 'Card', exact: true }).click()
    await bar(page).getByRole('button', { name: 'Select' }).click()
    await page.mouse.dblclick(900, 330)
    // The card takes the keys once it is drawn.
    await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.isContentEditable)).toBe(true)
    await page.keyboard.type('Seeds to order.')
    await page.keyboard.press('Escape')
    await page.mouse.click(1200, 700)
    await shot(page, `things-${theme}`)

    const listed = async (name: string) => {
      await expect(over(page).first()).toBeVisible()
      await page.waitForTimeout(600)
      await shot(page, `selected-${name}-${theme}`)
      console.log(name, JSON.stringify(await over(page).first().evaluate((el) => [...el.querySelectorAll('editor-icon-button, editor-menu-button')]
        .map((one) => one.getAttribute('aria-label') ?? (one as HTMLElement & { tooltip?: unknown }).tooltip?.toString() ?? one.textContent?.trim()))))
    }
    await page.mouse.click(420, 570)
    await listed('shape')
    await over(page).getByRole('button', { name: 'More' }).click()
    await shot(page, `selected-more-${theme}`)
    console.log('more', JSON.stringify(await page.locator('editor-menu-action').allInnerTexts()))
    await page.keyboard.press('Escape')
    await page.mouse.click(1200, 700)
    await page.mouse.click(760, 536)
    await listed('arrow')
    await page.mouse.click(1200, 700)
    await page.mouse.click(900, 330)
    await listed('card')
    await page.mouse.click(1200, 700)
    await bar(page).getByRole('button', { name: 'Frame' }).click()
    await drag(page, [380, 470], [640, 660])
    await listed('frame')
    await page.mouse.click(1200, 700)
    await entries(page, theme)
    // Firefox cannot be made to stand in for a phone.
    if (browser.browserType().name() === 'chromium') await onAPhone(browser, page, theme)
    await first.context.close()
  })
}

/** The ways between the page and the canvas, and what each says of the other. */
async function entries(page: Page, theme: string) {
  const more = tabOf(page).locator('button[aria-label="More"]')
  await more.click()
  // On the canvas the line of who can read is first, and pressing it lists everybody.
  const line = page.getByRole('menuitem').first()
  await expect(line).toContainText('can read and edit this')
  await shot(page, `more-canvas-${theme}`)
  await line.click()
  await expect(page.getByRole('dialog', { name: 'Who can read and edit this note' })).toContainText('What this does not stop')
  await page.keyboard.press('Escape')
  await more.click()
  await page.getByRole('menuitem', { name: 'Show as page' }).click()
  const row = tabOf(page).getByRole('button', { name: /On the canvas/ })
  await expect(row).toContainText('Seeds to order.')
  // A card that is on the canvas alone is in the row, and not among the page's words.
  await expect(tabOf(page).getByText('Seeds to order.')).toHaveCount(1)
  // It follows the words, and its parts are on one line.
  const last = (await tabOf(page).getByText('Beds along the south wall.').boundingBox())!
  expect((await row.boundingBox())!.y - last.y).toBeLessThan(140)
  const middles = await row.locator('> *').evaluateAll((parts) => parts.map((part) => {
    // Of what is drawn, which a part stretched over the row does not have at its middle.
    const drawn = document.createRange()
    drawn.selectNodeContents(part)
    const box = part.tagName === 'SPAN' ? drawn.getBoundingClientRect() : part.getBoundingClientRect()
    return Math.round(box.y + box.height / 2)
  }))
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(3)
  await shot(page, `page-canvas-row-${theme}`)
  await row.click()
  await expect(bar(page)).toBeVisible()
  await more.click()
  await expect(page.getByRole('menuitem', { name: 'Show as page' })).toBeVisible()
  await page.keyboard.press('Escape')
}

/** A finger, which `page.mouse` is not. */
async function swipe(page: Page, from: [number, number], to: [number, number]) {
  const touch = await page.context().newCDPSession(page)
  const at = (step: number) => [{ x: from[0] + (to[0] - from[0]) * step / 8, y: from[1] + (to[1] - from[1]) * step / 8 }]
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
  for (let step = 1; step <= 8; step++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step) })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await touch.detach()
}

/** The same note on a phone: it can be moved about and looked at, and nothing on it can be changed. */
async function onAPhone(browser: Browser, desk: Page, theme: string) {
  await desk.mouse.click(1200, 700)
  const deskCard = desk.getByText('Seeds to order.')
  const before = await deskCard.boundingBox()
  // A person, as the computer is: no token.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  await context.addInitScript((name) => { localStorage.setItem('hundredfold-onboarded', 'true'); localStorage.setItem('hundredfold-theme', name) }, theme)
  const page = await context.newPage()
  await page.goto(desk.url(), { waitUntil: 'networkidle' })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).tap()
  await expect(tabOf(page).getByText('View only on a phone')).toBeVisible()
  await expect(bar(page).getByRole('button')).toHaveCount(3)
  // Nor does the bar above offer to undo what cannot have been done.
  await expect(tabOf(page).getByRole('button', { name: 'Undo' })).toHaveCount(0)
  const card = page.getByText('Seeds to order.')
  await expect(card).toBeAttached()
  await bar(page).getByRole('button', { name: 'Fit everything' }).tap()
  await page.waitForTimeout(600)
  await shot(page, `phone-canvas-${theme}-390`)
  const at = (await card.boundingBox())!
  // A drag that starts on the card moves the canvas, not the card.
  const middle: [number, number] = [at.x + at.width / 2, at.y + at.height / 2]
  await swipe(page, middle, [middle[0] + 40, middle[1] + 120])
  await expect.poll(async () => (await card.boundingBox())!.y - at.y).toBeGreaterThan(60)
  await page.touchscreen.tap(middle[0] + 40, middle[1] + 120)
  await page.touchscreen.tap(middle[0] + 40, middle[1] + 120)
  await page.waitForTimeout(600)
  await expect(over(page)).toHaveCount(0)
  // Two taps made no card and opened none to type in.
  await expect(page.locator('affine-edgeless-note')).toHaveCount(2)
  await expect(page.locator('[data-note-tab] [contenteditable="true"]').filter({ visible: true })).toHaveCount(0)
  await expect(card).toBeAttached()
  await shot(page, `phone-canvas-moved-${theme}-390`)
  // The page is typed in on a phone as ever.
  await tabOf(page).getByRole('button', { name: 'Show as page' }).tap()
  await tabOf(page).getByText('Beds along the south wall.').tap()
  await page.keyboard.press('End')
  await page.keyboard.type(' Twelve of them.')
  await expect(desk.getByText('Twelve of them.', { exact: false })).toBeAttached()
  expect(await deskCard.boundingBox()).toEqual(before)
  await context.close()
}

/** What is on the canvas: each shape and arrow with what it joins, and the frames and cards. */
const onCanvas = (page: Page) => page.evaluate(() => {
  type Thing = { id: string; type: string; source?: { id?: string }; target?: { id?: string } }
  const { store } = (document.querySelector('[data-note-tab] editor-host') as unknown as { std: { store: { getModelsByFlavour(flavour: string): object[] } } }).std
  const surface = store.getModelsByFlavour('affine:surface')[0] as { elementModels: Thing[] }
  const things = surface.elementModels.map((one) => ({ id: one.id, type: one.type, ends: [one.source?.id, one.target?.id].filter(Boolean) as string[] }))
  const blocks = (flavour: string) => (store.getModelsByFlavour(flavour) as Array<{ id: string }>).map((one) => one.id)
  const there = new Set([...things.map((one) => one.id), ...blocks('affine:note')])
  return {
    things: things.sort((a, b) => a.id.localeCompare(b.id)),
    frames: blocks('affine:frame'),
    cards: blocks('affine:note'),
    loose: things.flatMap((one) => one.ends.filter((end) => !there.has(end))),
  }
})

/** A card just made takes a moment to be ready for keys. */
const typingStarts = (page: Page) =>
  expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.isContentEditable)).toBe(true)

test('deleting a frame takes the arrows joined to what was in it, and undo and redo agree', async ({ browser }) => {
  test.setTimeout(120_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar(page)).toBeVisible()
  const draw = async (tool: 'Shape' | 'Arrow' | 'Frame', from: [number, number], to: [number, number]) => {
    await bar(page).getByRole('button', { name: tool }).click()
    await page.keyboard.press('Escape')
    await drag(page, from, to)
  }
  // Two shapes inside what will be the frame and one outside, joined in a row, and a card inside joined to it too.
  await draw('Shape', [420, 520], [500, 580])
  await draw('Shape', [620, 520], [700, 580])
  await draw('Shape', [1100, 520], [1180, 580])
  await draw('Arrow', [500, 550], [620, 550])
  await draw('Arrow', [700, 550], [1100, 550])
  await page.mouse.dblclick(520, 680)
  await typingStarts(page)
  await page.keyboard.type('Sow in May.')
  await page.keyboard.press('Escape')
  await page.mouse.click(1300, 760)
  await draw('Arrow', [760, 700], [1140, 580])
  await draw('Frame', [380, 470], [1000, 800])
  const made = await onCanvas(page)
  expect([made.things.length, made.frames.length, made.cards.length]).toEqual([6, 1, 2])

  // The editor makes one step to undo of what is done within half a second.
  await page.waitForTimeout(1000)
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await onCanvas(page)).frames).toEqual([])
  const deleted = await onCanvas(page)
  expect(deleted.things.map((one) => one.type)).toEqual(['shape'])
  expect(deleted.cards).toHaveLength(1)
  await shot(page, 'frame-deleted')

  await bar(page).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => onCanvas(page)).toEqual(made)
  await bar(page).getByRole('button', { name: 'Redo' }).click()
  await expect.poll(async () => onCanvas(page)).toEqual(deleted)
  // And the gateway has nothing to say about what was sent.
  await page.waitForTimeout(2000)
  await expect(tabOf(page).locator('[data-note-offers]')).toHaveCount(0)
  await first.context.close()
})

/** Every block of the note as it is stored, the canvas's elements among them. */
const stored = (page: Page) => page.evaluate(() => {
  const host = document.querySelector('[data-note-tab] editor-host') as unknown as { std: { store: { spaceDoc: { getMap(name: string): { toJSON(): Record<string, unknown> } } } } }
  return host.std.store.spaceDoc.getMap('blocks').toJSON()
})

/** Undoes the newest change in the note, on the gateway. */
const undoOnGateway = (page: Page) => page.evaluate(async () => {
  const id = document.querySelector('[data-note-tab]')!.getAttribute('data-note-tab')
  const { changes } = (await (await fetch(`/api/human-notes/${id}/changes`, { cache: 'no-store' })).json()) as { changes: Array<{ id: string; kind: string; undoneBy: string | null }> }
  const newest = changes.reverse().find((change) => change.kind === 'edit' && !change.undoneBy)!
  const answer = await fetch(`/api/human-notes/${id}/changes/${newest.id}/undo`, { method: 'POST', headers: { 'content-type': 'application/json' } })
  return { status: answer.status, ...((await answer.json()) as { kept?: unknown[] }) }
})

/** What the page sends of a note: `one` for an update marked as one action, `bare` for an update with no mark. */
function sentBy(page: Page): string[] {
  const sent: string[] = []
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
    if (!socket.url().includes('human-notes')) return
    const [frame, message] = payload as Buffer
    // The first byte is the frame's kind, and in a sync frame 2 is the message that carries an update.
    if (frame === 1) sent.push('one')
    else if (frame === 0 && message === 2) sent.push('bare')
  }))
  return sent
}

test('each action on the canvas goes as one marked update, and undo of it on the gateway is exact', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  const sent = sentBy(page)
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  // With words in it, the note's own card is what the canvas opens on, so that places on the screen stay put.
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Stall plan')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Borrow a table.')
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar(page)).toBeVisible()
  const tool = async (name: 'Select' | 'Shape' | 'Arrow' | 'Pen' | 'Eraser' | 'Frame') => {
    await bar(page).getByRole('button', { name, exact: true }).click()
    if (name !== 'Select') await page.keyboard.press('Escape')
  }
  const draw = async (name: 'Shape' | 'Arrow' | 'Pen' | 'Eraser' | 'Frame', from: [number, number], to: [number, number]) => {
    await tool(name)
    await drag(page, from, to)
  }
  const nothingChosen = async () => {
    await tool('Select')
    await page.mouse.click(1300, 780)
  }

  // Something of each kind to change, then the page is left, which ends that change.
  await draw('Shape', [420, 520], [520, 600])
  await draw('Shape', [700, 520], [800, 600])
  await draw('Arrow', [520, 560], [700, 560])
  await draw('Pen', [900, 640], [1000, 560])
  await draw('Frame', [380, 470], [840, 700])
  await page.waitForTimeout(1500)
  await page.reload({ waitUntil: 'networkidle' })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar(page)).toBeVisible()
  await page.waitForTimeout(1500)

  const frameTitle = tabOf(page).locator('affine-frame-title').first()
  const kinds: Array<[string, () => Promise<void>]> = [
    ['a shape added', () => draw('Shape', [1100, 520], [1200, 600])],
    ['an arrow added', () => draw('Arrow', [800, 590], [1100, 700])],
    ['a pen stroke', () => draw('Pen', [1100, 640], [1200, 560])],
    ['a stroke rubbed out', () => draw('Eraser', [950, 540], [950, 660])],
    ['a card added', async () => { await tool('Select'); await page.mouse.dblclick(1000, 330) }],
    ['a frame added', () => draw('Frame', [1060, 470], [1260, 660])],
    ['a shape with an arrow on it moved', async () => { await tool('Select'); await drag(page, [420, 560], [420, 660]) }],
    ['a shape resized', async () => {
      await tool('Select')
      await page.mouse.click(800, 530)
      await page.waitForTimeout(1200)
      sent.length = 0
      await drag(page, [800, 600], [840, 640])
    }],
    ['a thing nudged with a key', async () => {
      await tool('Select')
      await page.mouse.click(800, 530)
      await page.waitForTimeout(1200)
      sent.length = 0
      await page.keyboard.press('ArrowRight')
    }],
    ['a shape removed with its arrow', async () => {
      await tool('Select')
      await page.mouse.click(800, 530)
      await page.waitForTimeout(1200)
      sent.length = 0
      await page.keyboard.press('Delete')
    }],
    // A copy, its paste and a cut, on a shape drawn at the start. A copy alone changes nothing and sends nothing.
    ['a thing pasted', async () => {
      await tool('Select')
      await page.mouse.click(750, 520)
      await page.keyboard.press('ControlOrMeta+c')
      await page.waitForTimeout(1200)
      sent.length = 0
      await page.mouse.move(1250, 760)
      await page.keyboard.press('ControlOrMeta+v')
    }],
    ['a thing duplicated', async () => {
      await tool('Select')
      await page.mouse.click(750, 520)
      await over(page).getByRole('button', { name: 'More' }).click()
      await page.waitForTimeout(700)
      sent.length = 0
      await page.locator('editor-menu-action').filter({ hasText: 'Duplicate' }).click()
    }],
    ['a thing cut', async () => {
      await tool('Select')
      await page.mouse.click(750, 520)
      await page.waitForTimeout(1200)
      sent.length = 0
      await page.keyboard.press('ControlOrMeta+x')
    }],
    ['a frame moved with what is in it', async () => {
      await tool('Select')
      const box = (await frameTitle.boundingBox())!
      await drag(page, [box.x + box.width / 2, box.y + box.height / 2], [box.x + box.width / 2 + 60, box.y + box.height / 2 + 40])
    }],
    ['a card nudged with a key', async () => {
      await tool('Select')
      const box = (await tabOf(page).locator('affine-edgeless-note').first().boundingBox())!
      await page.mouse.click(box.x + 8, box.y + box.height / 2)
      await page.waitForTimeout(1200)
      sent.length = 0
      await page.keyboard.press('ArrowRight')
    }],
    ['a frame nudged with a key', async () => {
      await tool('Select')
      await frameTitle.click()
      await page.waitForTimeout(1200)
      sent.length = 0
      await page.keyboard.press('Shift+ArrowDown')
    }],
    ['a frame removed with what is in it', async () => {
      await tool('Select')
      await frameTitle.click()
      await page.waitForTimeout(1200)
      sent.length = 0
      await page.keyboard.press('Delete')
    }],
  ]
  // Headless WebKit on Linux neither pastes nor, on the canvas, cuts from the keyboard.
  const webkit = browser.browserType().name() === 'webkit'
  for (const [kind, act] of kinds.filter(([kind]) => !webkit || (kind !== 'a thing pasted' && kind !== 'a thing cut'))) {
    await nothingChosen()
    await page.waitForTimeout(1500)
    const before = await stored(page)
    sent.length = 0
    await act()
    await page.waitForTimeout(1500)
    expect(await stored(page), `${kind}: something changed`).not.toEqual(before)
    expect(sent, `${kind}: what was sent`).toEqual(['one'])
    const undone = await undoOnGateway(page)
    expect([undone.status, undone.kept ?? []], `${kind}: the gateway undid it`).toEqual([200, []])
    await expect.poll(() => stored(page), { message: `${kind}: exactly as before` }).toEqual(before)
  }
  await expect(tabOf(page).locator('[data-note-offers]')).toHaveCount(0)
  await first.context.close()
})

test('the keys the bar names pick their tools, and the highlighter has none', async ({ browser }) => {
  test.setTimeout(120_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar(page)).toBeVisible()
  await page.waitForTimeout(1500)
  await page.mouse.click(1300, 780)
  const chosen = () => bar(page).locator('[aria-pressed="true"]').getAttribute('aria-label')
  for (const [key, name] of [['h', 'Move around'], ['n', 'Card'], ['s', 'Shape'], ['c', 'Arrow'], ['p', 'Pen'], ['e', 'Eraser'], ['f', 'Frame'], ['v', 'Select']]) {
    await page.keyboard.press(key!)
    await expect.poll(chosen, { message: key }).toBe(name)
    // And the app's own keys, `N` for a new chat among them, have not taken the person elsewhere.
    await expect(bar(page)).toBeVisible()
  }
  await page.keyboard.press('Shift+P')
  await page.waitForTimeout(500)
  // The bar shows a tool it does not know as Select, so the editor is asked which it holds.
  const held = () => page.evaluate(() => {
    const host = document.querySelector('[data-note-tab] editor-host') as unknown as { std: { getOptional(of: unknown): unknown }; querySelector(of: string): { gfx: { tool: { currentToolName$: { peek(): string } } } } }
    return host.querySelector('affine-edgeless-root').gfx.tool.currentToolName$.peek()
  })
  expect(await held()).toBe('default')
  // The same from a button of the bar, which the keyboard reaches and the editor does not hold.
  await bar(page).getByRole('button', { name: 'Undo' }).focus()
  await bar(page).getByRole('button', { name: 'Select' }).click()
  await page.keyboard.press('c')
  await expect.poll(chosen).toBe('Arrow')
  await page.keyboard.press('n')
  await expect.poll(chosen).toBe('Card')
  await page.keyboard.press('v')
  await expect.poll(chosen).toBe('Select')
  await expect(bar(page)).toBeVisible()
  // In a card, the same keys are letters.
  await page.mouse.dblclick(900, 600)
  await typingStarts(page)
  await page.keyboard.type('sP vase')
  await expect(tabOf(page).locator('affine-edgeless-note').filter({ hasText: 'sP vase' })).toBeVisible()
  expect(await chosen()).toBe('Select')
  await first.context.close()
})

test('a canvas opens with what is on it in view, wherever that is', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Far field')
  const showCanvas = async () => {
    await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
    await expect(bar(page)).toBeVisible()
    await page.waitForTimeout(1500)
  }
  await showCanvas()
  // A long way from where the note's own empty card is.
  await bar(page).getByRole('button', { name: 'Move around' }).click()
  for (let swipe = 0; swipe < 4; swipe++) await drag(page, [1200, 750], [450, 300])
  await bar(page).getByRole('button', { name: 'Shape' }).click()
  await page.keyboard.press('Escape')
  await drag(page, [600, 450], [760, 550])
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  /** Whether the shape is wholly inside what the canvas shows. */
  const inView = () => page.evaluate(() => {
    type Root = Element & { gfx: { viewport: { viewportBounds: { x: number; y: number; w: number; h: number } }; surface: { elementModels: { type: string; xywh: string }[] } } }
    const { viewport, surface } = (document.querySelector('[data-note-tab] affine-edgeless-root') as unknown as Root).gfx
    const [x, y, w, h] = JSON.parse(surface.elementModels.find((one) => one.type === 'shape')!.xywh) as [number, number, number, number]
    const shown = viewport.viewportBounds
    return x >= shown.x && y >= shown.y && x + w <= shown.x + shown.w && y + h <= shown.y + shown.h
  })
  await page.reload({ waitUntil: 'networkidle' })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await showCanvas()
  await expect.poll(inView).toBe(true)
  await shot(page, 'canvas-opened-far')
})

/** A new note with one line on its page. */
async function written(page: Page, title: string, line: string) {
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type(title)
  await page.keyboard.press('Enter')
  await page.keyboard.type(line)
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
}

const asCanvas = async (page: Page) => {
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar(page)).toBeVisible()
  await page.waitForTimeout(1500)
}

const asPage = async (page: Page) => {
  await tabOf(page).getByRole('button', { name: 'Show as page' }).click()
  await expect(bar(page)).toHaveCount(0)
  await expect(tabOf(page)).toContainText('Show')
}

test('the card that holds the page cannot be removed from the canvas', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await written(page, 'Keep this', 'Show the words.')
  await asCanvas(page)
  const card = tabOf(page).locator('affine-edgeless-note')
  const chooseCard = async () => {
    const box = (await card.boundingBox())!
    await bar(page).getByRole('button', { name: 'Select', exact: true }).click()
    await page.mouse.click(1300, 780)
    await page.mouse.click(box.x + 8, box.y + box.height / 2)
    await expect(over(page).first()).toBeVisible()
  }
  for (const key of ['Backspace', 'Delete', 'ControlOrMeta+x']) {
    await chooseCard()
    await page.keyboard.press(key)
    await page.waitForTimeout(700)
    await expect(card, key).toHaveCount(1)
    await expect(card, key).toContainText('Show the words.')
  }
  const box = (await card.boundingBox())!
  await bar(page).getByRole('button', { name: 'Eraser' }).click()
  await page.keyboard.press('Escape')
  await drag(page, [box.x - 20, box.y + box.height / 2], [box.x + 200, box.y + box.height / 2])
  await page.waitForTimeout(700)
  await expect(card).toContainText('Show the words.')
  expect(await card.evaluate((element) => getComputedStyle(element).opacity)).toBe('1')
  await shot(page, 'card-kept')
  // A copy is the canvas's own: the page says nothing twice, and the copy can be removed again.
  // Headless WebKit on Linux pastes nothing from the keyboard.
  for (const copy of browser.browserType().name() === 'webkit' ? ['duplicate'] : ['paste', 'duplicate']) {
    await chooseCard()
    if (copy === 'paste') {
      await page.keyboard.press('ControlOrMeta+c')
      await page.waitForTimeout(700)
      await page.mouse.move(900, 700)
      await page.keyboard.press('ControlOrMeta+v')
    } else {
      await over(page).getByRole('button', { name: 'More' }).click()
      await page.locator('editor-menu-action').filter({ hasText: 'Duplicate' }).click()
    }
    await expect(card, copy).toHaveCount(2)
    await page.waitForTimeout(700)
    await asPage(page)
    await expect(tabOf(page).locator('affine-paragraph').filter({ hasText: 'Show the words.' }), copy).toHaveCount(1)
    await asCanvas(page)
    const made = card.nth(1)
    const at = (await made.boundingBox())!
    await page.mouse.click(1300, 780)
    await page.mouse.click(at.x + 20, at.y + at.height - 8)
    await page.keyboard.press('Delete')
    await expect(card, copy).toHaveCount(1)
  }
  await asPage(page)
  await expect(tabOf(page).locator('affine-paragraph').first()).toContainText('Show the words.')
  await first.context.close()
})

test('what can be undone is kept between the page and the canvas', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await written(page, 'Both ways', 'Show this.')
  await page.waitForTimeout(700)
  await page.keyboard.type(' Charlie.')
  await asCanvas(page)
  await bar(page).getByRole('button', { name: 'Shape' }).click()
  await page.keyboard.press('Escape')
  await drag(page, [600, 500], [760, 600])
  await page.waitForTimeout(700)
  await asPage(page)
  await asCanvas(page)
  // The shape first, then the words typed on the page before it.
  const card = tabOf(page).locator('affine-edgeless-note')
  const shapes = () => page.evaluate(() => (document.querySelector('[data-note-tab] affine-edgeless-root') as unknown as { gfx: { surface: { elementModels: unknown[] } } }).gfx.surface.elementModels.length)
  expect(await shapes()).toBe(1)
  await bar(page).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(shapes).toBe(0)
  await expect(card).toContainText('Charlie.')
  await bar(page).getByRole('button', { name: 'Undo' }).click()
  await expect(card).not.toContainText('Charlie.')
  await asPage(page)
  await tabOf(page).locator('affine-paragraph').first().click()
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect(tabOf(page).locator('affine-paragraph').first()).toContainText('Charlie.')
  await first.context.close()
})

test('where the canvas cannot be fetched the page stays, and it is said', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await written(page, 'No canvas', 'Show nothing.')
  await page.route(/canvas-parts-.*\.js/, (route) => route.abort())
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(page.getByText('The canvas could not be loaded. Reload to try again.')).toBeVisible()
  await expect(tabOf(page).getByRole('button', { name: 'Show as canvas' })).toBeVisible()
  await shot(page, 'canvas-not-loaded')
  await tabOf(page).locator('affine-paragraph').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Still here.')
  await expect(tabOf(page).locator('affine-paragraph').first()).toContainText('Still here.')
  await expect(tabOf(page).locator('[data-note-saving]')).toHaveText('Saved')
  await first.context.close()
})

// One thing after another with no click between, with the mouse as fast as a test moves it and as slow as a hand: a text
// left selected by one would take the next for the browser's own drag, and it would break off.
for (const pace of ['quick', 'slow'] as const) {
  test(`frame, shape, arrow and pen are each drawn whole, ${pace}`, async ({ browser }) => {
    test.setTimeout(240_000)
    const first = await open(browser, { person: true })
    const page = first.page
    await written(page, 'Beds', 'Sow in May.')
    await asCanvas(page)
    // Words typed in a card, then left.
    await page.mouse.dblclick(520, 680)
    await typingStarts(page)
    await page.keyboard.type('Beans.')
    await page.keyboard.press('Escape')
    await bar(page).getByRole('button', { name: 'Select', exact: true }).click()
    await page.mouse.click(1300, 780)
    const pull = async (tool: 'Arrow' | 'Frame' | 'Shape' | 'Pen', from: [number, number], to: [number, number]) => {
      await bar(page).getByRole('button', { name: tool }).click()
      await page.keyboard.press('Escape')
      await page.mouse.move(...from)
      await page.mouse.down()
      for (let step = 1; step <= 10; step++) {
        await page.mouse.move(from[0] + (to[0] - from[0]) * step / 10, from[1] + (to[1] - from[1]) * step / 10)
        if (pace === 'slow') await page.waitForTimeout(60)
      }
      await page.mouse.up()
      await page.waitForTimeout(300)
      expect(await page.evaluate(() => String(document.getSelection())), `after ${tool}`).toBe('')
    }
    /** The width and height of the newest thing of a kind, as stored. */
    const size = (kind: 'connector' | 'shape' | 'brush' | 'frame') => page.evaluate((wanted) => {
      const { gfx } = document.querySelector('[data-note-tab] affine-edgeless-root') as unknown as { gfx: { gfxElements: { type?: string; flavour?: string; xywh: string }[] } }
      const made = gfx.gfxElements.filter((one) => one.type === wanted || one.flavour === `affine:${wanted}`).at(-1)
      return made ? (JSON.parse(made.xywh) as number[]).slice(2).map(Math.round) : []
    }, kind)
    // Some start on the words of the card, and the frame comes straight after one of those.
    for (const [tool, kind, from, to] of [
      ['Arrow', 'connector', [760, 700], [1140, 580]],
      ['Frame', 'frame', [380, 470], [1000, 800]],
      ['Shape', 'shape', [540, 690], [720, 780]],
      ['Frame', 'frame', [360, 450], [1060, 820]],
      ['Pen', 'brush', [560, 690], [700, 580]],
      ['Frame', 'frame', [340, 430], [1080, 840]],
    ] as const) {
      await pull(tool, [from[0], from[1]], [to[0], to[1]])
      const [width, height] = await size(kind)
      expect(width, `${tool} width`).toBeGreaterThan(Math.abs(to[0] - from[0]) * 0.8)
      expect(height, `${tool} height`).toBeGreaterThan(Math.abs(to[1] - from[1]) * 0.6)
    }
    await first.context.close()
  })
}

test('any tool straight after another is drawn to the end, with a slow mouse', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await written(page, 'Beds', 'Sow the beans in May, along the south wall.')
  await asCanvas(page)
  await page.mouse.click(1300, 780)
  // A press the browser took for its own drag never lets go on the page.
  await page.evaluate(() => {
    const seen = { released: 0, dragged: 0 }
    Object.assign(window, { seen })
    window.addEventListener('pointerup', () => { seen.released += 1 }, { capture: true })
    window.addEventListener('dragstart', (event) => { if (!event.defaultPrevented) seen.dragged += 1 })
  })
  const keys = { Arrow: 'c', Shape: 's', Pen: 'p', Frame: 'f', Select: 'v', Eraser: 'e' }
  const pull = async (tool: keyof typeof keys, from: [number, number], to: [number, number], after: string) => {
    await page.keyboard.press(keys[tool])
    const before = await page.evaluate(() => (window as unknown as { seen: { released: number } }).seen.released)
    await page.mouse.move(...from)
    await page.mouse.down()
    for (let step = 1; step <= 6; step++) {
      await page.mouse.move(from[0] + (to[0] - from[0]) * step / 6, from[1] + (to[1] - from[1]) * step / 6)
      await page.waitForTimeout(40)
    }
    await page.mouse.up()
    await page.waitForTimeout(100)
    const now = await page.evaluate(() => ({ ...(window as unknown as { seen: { released: number; dragged: number } }).seen, text: String(document.getSelection()) }))
    expect(now, after).toEqual({ released: before + 1, dragged: 0, text: '' })
  }
  const tools = ['Arrow', 'Shape', 'Pen', 'Frame', 'Select'] as const
  let at = 0
  for (const one of tools) {
    for (const next of [...tools, 'Eraser' as const]) {
      // Across the card's words and the room beside it, a little further along each time.
      const x = 380 + (at++ % 10) * 30
      await pull(one, [x, 520], [x + 260, 720], `${one} before ${next}`)
      await pull(next, [x + 40, 700], [x + 300, 540], `${next} after ${one}`)
    }
  }
  await first.context.close()
})

test('beside a canvas, the fields of the rest of the app keep their keys and the app its shortcuts', async ({ browser, browserName }) => {
  test.setTimeout(180_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await written(page, 'Beds', 'Sow the beans in May.')
  // The note beside the chat, as a canvas.
  await dragTab(page, page.locator('[data-pane-tab-id^="note:"]').filter({ visible: true }).last(), pane(page, first.chat), { x: 0.92, y: 0.4 })
  await expect(page.locator(`[data-chat-pane-session="${first.chat}"]`)).toBeVisible()
  await asCanvas(page)
  const note = () => page.evaluate(() => {
    const host = document.querySelector('[data-note-tab] editor-host') as unknown as { std: { store: { spaceDoc: { getMap(name: string): { toJSON(): unknown } } } } }
    return JSON.stringify(host.std.store.spaceDoc.getMap('blocks').toJSON())
  })
  // The card is chosen, and the pointer is left resting on the canvas: the editor is then listening.
  const card = (await tabOf(page).locator('affine-edgeless-note').boundingBox())!
  const over: [number, number] = [card.x + card.width / 2, card.y + card.height / 2]
  await page.mouse.click(...over)
  const before = await note()

  const composer = page.locator(`[data-chat-grid-pane="${first.chat}"] textarea`)
  const search = sidebar(page).getByLabel('Search all notes')
  const palette = page.getByRole('dialog').getByRole('textbox')
  for (const [what, field] of [['the composer', composer], ['Search all notes', search]] as const) {
    // Reached without the pointer leaving the canvas, as by a key of the app's.
    await field.focus()
    await page.mouse.move(over[0] + 5, over[1] + 5)
    await page.keyboard.type('beans')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Delete')
    await expect(field, what).toHaveValue('bean')
    // Headless WebKit on Linux pastes nothing from the keyboard.
    if (browserName !== 'webkit') {
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.press('ControlOrMeta+x')
      await expect(field, what).toHaveValue('')
      await page.keyboard.press('ControlOrMeta+v')
      await expect(field, what).toHaveValue('bean')
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.press('ControlOrMeta+c')
      await page.keyboard.press('End')
      await page.keyboard.press('ControlOrMeta+v')
      await expect(field, what).toHaveValue('beanbean')
    }
    await page.keyboard.press('ControlOrMeta+k')
    await expect(palette, what).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(palette, what).toHaveCount(0)
    await field.fill('')
  }
  expect(await note()).toBe(before)
  // Back on the canvas, it takes keys again.
  await page.mouse.click(over[0], over[1] + 200)
  await page.keyboard.press('s')
  await expect(bar(page).locator('[aria-pressed="true"]')).toHaveAttribute('aria-label', 'Shape')
  await first.context.close()
})
