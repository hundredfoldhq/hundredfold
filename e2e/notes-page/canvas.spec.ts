// The canvas of a note, on a real gateway. Every word is made up.
import { expect, test, type Browser, type Page } from '@playwright/test'
import { intoNotes, open, sidebar } from '../notes-tabs/notes-app'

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
    await page.waitForTimeout(500)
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
    await onAPhone(browser, page, theme)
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
    things: things.toSorted((a, b) => a.id.localeCompare(b.id)),
    frames: blocks('affine:frame'),
    cards: blocks('affine:note'),
    loose: things.flatMap((one) => one.ends.filter((end) => !there.has(end))),
  }
})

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
  await page.waitForTimeout(500)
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
