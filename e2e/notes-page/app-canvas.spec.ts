/** A custom app on the canvas of a note: selecting it and using it, who ends its use, moving it about, and the ways on to the canvas. */
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from '../../packages/web/node_modules/lz-string'
import { intoNotes, newOwnNote, open as openApp } from '../notes-tabs/notes-app'
import { appsOnCanvas, box, carry, drawArrow, drawShape, hold, kept, order, putApp, putAppOnCanvas, putCard, serveApps, setProp, takeOut } from './app-notes'
import { ID, open, standIn, type Gateway, type Sample } from './notes-page'

/** An app that is the same as its page and its panel. */
const BOTH = `import { React } from '@hundredfold/app'
export const Page = () => React.createElement('div', { style: { padding: 12 } }, React.createElement('input', { 'aria-label': 'Field' }))
export const Panel = Page
export default Page`

/** An app with a field, and far more than fits. */
const TALL = `import { React } from '@hundredfold/app'
export const Page = () => React.createElement('div', { style: { padding: 12, height: 3000, flexShrink: 0 } }, React.createElement('input', { 'aria-label': 'Field' }))
export default Page`

const AT = [60, 40, 480, 360] as const

interface Setup extends Partial<Sample> {
  /** Where the apps straight on the canvas stand. */
  at?: (readonly [number, number, number, number])[]
  props?: Record<string, unknown>
  /** One on the page as well. */
  onPage?: boolean
  source?: string
  phone?: boolean
  apps?: Parameters<typeof serveApps>[1]
}

async function opened(browser: Browser, phone: boolean) {
  if (!phone) return open(browser)
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  return { context, page: await context.newPage() }
}

/** A note shown as a canvas. Its own card is far to the left of the apps, which are in the view. */
async function canvas(browser: Browser, { at = [AT], props, onPage = false, source, phone = false, apps, ...sample }: Setup = {}) {
  const { context, page } = await opened(browser, phone)
  await serveApps(page, apps, source)
  const gateway = await standIn(page, sample)
  const inPage = onPage ? putApp(gateway) : ''
  const ids = at.map((where) => putAppOnCanvas(gateway, [where[0] + 1000, where[1], where[2], where[3]], props))
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  const note = page.locator(`[data-note-tab="${ID}"]`)
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  await note.getByRole('button', { name: 'Show as canvas' }).click()
  const tools = note.getByRole('toolbar', { name: 'Canvas tools' })
  await tools.getByRole('button', { name: 'Fit everything' }).click()
  const appOf = (id: string) => {
    const block = note.locator(`[data-block-id="${id}"]:is(note-app, note-app-on-canvas)`)
    const frame = block.locator('iframe[data-app-frame]')
    return { block, room: block.locator('.note-app-room'), frame, field: frame.contentFrame().locator('iframe').contentFrame().getByLabel('Field') }
  }
  const first = appOf(ids[0] ?? inPage)
  if (!phone && ids.length) await expect(first.field).toBeVisible()
  await page.waitForTimeout(300)
  const doc = () => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())
  return { context, page, gateway, note, tools, ids, inPage, appOf, ...first, doc, body: note.locator('[data-note-body]') }
}

const xywh = (gateway: Gateway, id: string) => (JSON.parse(String(kept(gateway, id)?.['prop:xywh'])) as number[]).map(Math.round)
const inUse = (room: Locator) => expect(room).toHaveAttribute('data-in-use', '')
const notInUse = (room: Locator) => expect(room).not.toHaveAttribute('data-in-use', '')
const handles = (page: Page) => page.locator('edgeless-selected-rect .handle')

/** The app in the sidebar. */
const inRail = (page: Page) => page.getByRole('navigation').getByRole('button', { name: 'Seed box' }).or(page.getByRole('navigation').getByRole('link', { name: 'Seed box' })).first()

/** The middle of an app, below its bar. */
async function pressIn(page: Page, block: Locator) {
  const { x, y, width, height } = await box(block)
  await page.mouse.click(x + width / 2, y + height / 2)
}

async function use(page: Page, { block, room }: { block: Locator; room: Locator }) {
  await pressIn(page, block)
  await page.waitForTimeout(350)
  await pressIn(page, block)
  await inUse(room)
}

async function type(page: Page, field: Locator, words: string, browserName: string) {
  await field.click()
  if (browserName === 'firefox') await field.click()
  await page.keyboard.type(words)
}

/** The card of the page is written in. */
async function intoCard(page: Page, note: Locator) {
  for (let press = 0; press < 2; press += 1) {
    const words = await box(note.getByText('Order seed potatoes'))
    await page.mouse.click(words.x + 20, words.y + 5)
    await page.waitForTimeout(400)
  }
}

async function drag(page: Page, from: { x: number; y: number }, by: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + by.x / 2, from.y + by.y / 2, { steps: 4 })
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 4 })
  await page.mouse.up()
}

test('the first press selects an app and the next one uses it, and what is typed in it is not the canvas\'s', async ({ browser, browserName }) => {
  const { context, page, tools, block, room, field, doc } = await canvas(browser)
  const before = doc()
  await pressIn(page, block)
  await expect(handles(page).first()).toBeVisible()
  await expect(block.locator('affine-block-selection')).toBeHidden()
  await notInUse(room)
  await page.waitForTimeout(350)
  await pressIn(page, block)
  await inUse(room)
  await expect(handles(page)).toHaveCount(0)
  await expect(block.locator('[data-note-app-bar]')).toContainText('Seed box')
  await type(page, field, 'vthnpsekf', browserName)
  await expect(field).toHaveValue('vthnpsekf')
  for (const key of ['Backspace', 'Delete', 'Control+a', 'Control+z', 'ArrowLeft']) await page.keyboard.press(key)
  await page.waitForTimeout(200)
  expect(doc()).toBe(before)
  await expect(tools.getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true')
  // Out to the selected app, and in again by the keyboard.
  await page.keyboard.press('Escape')
  await notInUse(room)
  await expect(handles(page).first()).toBeVisible()
  await page.keyboard.press('Enter')
  await inUse(room)
  await page.keyboard.press('Escape')
  await notInUse(room)
  await page.keyboard.press('h')
  await expect(tools.getByRole('button', { name: 'Move around' })).toHaveAttribute('aria-pressed', 'true')
  expect(doc()).toBe(before)
  await context.close()
})

test('an app is gone into and come out of as often as somebody likes, with nothing in it pressed', async ({ browser }) => {
  const { context, page, inPage, appOf, note, doc, ...app } = await canvas(browser, { onPage: true })
  await page.evaluate(() => {
    const heard: string[] = []
    Object.assign(window, { heard })
    window.addEventListener('message', ({ data }) => { if (typeof data?.says === 'string') heard.push(data.says) })
  })
  const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard.splice(0))
  const before = doc()
  await use(page, app)
  await page.keyboard.press('q')
  await expect.poll(heard).toEqual(['heard q'])
  const inAndOut = async (one: { room: Locator }) => {
    for (let time = 0; time < 2; time += 1) {
      await page.keyboard.press('Escape')
      await notInUse(one.room)
      await page.keyboard.press('Enter')
      await inUse(one.room)
      await heard()
      await page.keyboard.press('w')
      await expect.poll(heard).toEqual(['heard w'])
    }
    await page.keyboard.press('Escape')
    await notInUse(one.room)
  }
  await inAndOut(app)
  await note.getByRole('button', { name: 'Show as page' }).click()
  const onPage = appOf(inPage)
  await expect(onPage.field).toBeVisible()
  await onPage.block.locator('[data-note-app-bar]').click({ position: { x: 90, y: 10 } })
  await page.keyboard.press('Enter')
  await inUse(onPage.room)
  await inAndOut(onPage)
  expect(doc()).toBe(before)
  await context.close()
})

test('a press beside an app in use ends its use, and the canvas has the keys', async ({ browser }) => {
  const { context, page, tools, body, doc, ...app } = await canvas(browser)
  const before = doc()
  await use(page, app)
  const room = await box(body)
  await page.mouse.click(room.x + room.width - 30, room.y + 30)
  await notInUse(app.room)
  await expect(handles(page)).toHaveCount(0)
  await page.keyboard.press('h')
  await expect(tools.getByRole('button', { name: 'Move around' })).toHaveAttribute('aria-pressed', 'true')
  expect(doc()).toBe(before)
  await context.close()
})

test('the wheel is the canvas\'s until the app is in use', async ({ browser }) => {
  const { context, page, ...app } = await canvas(browser, { source: TALL })
  const at = await box(app.block)
  const wheel = async () => {
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.wheel(0, 40)
    await page.waitForTimeout(300)
  }
  await wheel()
  const moved = await box(app.block)
  expect(at.y - moved.y).toBeGreaterThan(10)
  await use(page, app)
  const fieldAt = await box(app.field)
  await wheel()
  expect((await box(app.block)).y).toBeCloseTo(moved.y, 0)
  expect((await box(app.field)).y).toBeLessThan(fieldAt.y - 10)
  await context.close()
})

test('in use it stands in front of everything, and not before or after', async ({ browser }) => {
  const { context, page, note, gateway, ids, ...app } = await canvas(browser)
  const [x, y] = xywh(gateway, ids[0]!) as [number, number]
  drawShape(gateway, [x + 300, y + 200, 300, 300])
  const card = putCard(gateway, [x + 300, y - 20, 300, 180])
  await page.waitForTimeout(500)
  const at = await box(app.block)
  const top = (where: { x: number; y: number }) => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-block-id]:is(note-app-on-canvas, affine-edgeless-note)')?.getAttribute('data-block-id') ?? '', where)
  const corner = { x: at.x + at.width * 0.9, y: at.y + 20 * (at.width / 480) }
  expect(await top(corner)).toBe(card)
  await page.mouse.click(at.x + at.width * 0.3, at.y + at.height / 2)
  await page.waitForTimeout(350)
  await page.mouse.click(at.x + at.width * 0.3, at.y + at.height / 2)
  await inUse(app.room)
  expect(await top(corner)).toBe(ids[0])
  const layer = () => app.block.evaluate((element) => Number(getComputedStyle(element).zIndex))
  const highest = await note.locator('.affine-edgeless-viewport canvas').evaluateAll((all) => Math.max(...all.map((one) => Number(getComputedStyle(one).zIndex) || 0)))
  expect(await layer()).toBeGreaterThan(highest)
  await page.keyboard.press('Escape')
  await notInUse(app.room)
  expect(await top(corner)).toBe(card)
  await context.close()
})

test('its use ends when somebody else moves, resizes or changes it, or covers it, and not for what happens beside it', async ({ browser, browserName }) => {
  const { context, page, gateway, ids, doc, tools, ...app } = await canvas(browser)
  const id = ids[0]!
  const [x, y, width, height] = xywh(gateway, id) as [number, number, number, number]
  // Cards as high as the editor makes one with nothing in it.
  const beside = putCard(gateway, [x + 600, y, 200, 48])
  await page.waitForTimeout(300)
  await use(page, app)
  await type(page, app.field, 'a', browserName)
  setProp(gateway, beside, 'xywh', `[${x + 620},${y},200,48]`)
  drawShape(gateway, [x + 600, y + 200, 100, 100])
  drawShape(gateway, [x + 50, y + 50, 100, 100], 'Zz')
  await page.waitForTimeout(400)
  await inUse(app.room)
  const ends: Record<string, () => void> = {
    moved: () => setProp(gateway, id, 'xywh', `[${x + 10},${y},${width},${height}]`),
    resized: () => setProp(gateway, id, 'xywh', `[${x + 10},${y},${width},${height + 20}]`),
    covered_by_a_shape: () => void drawShape(gateway, [x + 400, y + 300, 200, 200]),
    covered_by_a_card: () => void putCard(gateway, [x + 440, y + 20, 200, 48]),
    another_app: () => setProp(gateway, id, 'part', 'panel'),
  }
  for (const [what, act] of Object.entries(ends)) {
    await test.step(what, async () => {
      await app.room.evaluate((room) => room.hasAttribute('data-in-use')) || await use(page, app)
      act()
      await notInUse(app.room)
      const now = doc()
      // What was on its way to the app goes nowhere.
      await page.keyboard.type('vnsh')
      for (const key of ['Backspace', 'ArrowLeft', 'Shift+ArrowDown']) await page.keyboard.press(key)
      await page.waitForTimeout(150)
      expect(doc()).toBe(now)
      await expect(tools.getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.click(5, 400)
      await page.waitForTimeout(350)
    })
  }
  await context.close()
})

test('it is moved by its bar or its middle and resized by its corners, never too small, each one step to undo', async ({ browser }) => {
  const { context, page, gateway, ids, tools, block } = await canvas(browser)
  const id = ids[0]!
  const first = xywh(gateway, id)
  let at = await box(block)
  const zoom = at.width / first[2]!
  await drag(page, { x: at.x + at.width / 3, y: at.y + 10 }, { x: 40, y: 30 })
  await expect.poll(() => xywh(gateway, id)[0]!).toBeCloseTo(first[0]! + 40 / zoom, 0)
  const moved = xywh(gateway, id)
  at = await box(block)
  await drag(page, { x: at.x + at.width, y: at.y + at.height }, { x: -at.width, y: -at.height })
  await expect.poll(() => xywh(gateway, id).slice(2)).toEqual([240, 160])
  await expect(block.locator('[data-note-app-bar]')).toContainText('Seed box')
  const small = await box(block)
  // The history takes two changes as one where there is no time between them.
  await page.waitForTimeout(700)
  await drag(page, { x: small.x + small.width, y: small.y + small.height }, { x: 80, y: 20 })
  await expect.poll(() => xywh(gateway, id)[2]!).toBeCloseTo(240 + 80 / zoom, 0)
  // Each way by itself.
  expect(xywh(gateway, id)[3]!).toBeCloseTo(160 + 20 / zoom, 0)
  for (const before of [[...moved.slice(0, 2), 240, 160], moved, first]) {
    await tools.getByRole('button', { name: 'Undo' }).click()
    // To the nearest: a size that is changed by a corner moves the others by less than that.
    await expect.poll(() => Math.max(...xywh(gateway, id).map((value, at) => Math.abs(value - before[at]!)))).toBeLessThanOrEqual(1)
  }
  await context.close()
})

test('its menu gives it a size and takes it away, and the arrow keys move it, each one step to undo', async ({ browser }) => {
  const { context, page, gateway, ids, block, field } = await canvas(browser, { apps: [{ id: 'seed-box', hasPanel: true }], source: BOTH })
  const more = block.getByRole('button', { name: 'More for Seed box' })
  await more.click()
  await expect(page.getByRole('menuitem')).toHaveText(['Show its panel', 'Small', 'Medium', 'Large', 'Remove from the note'])
  await page.getByRole('menuitem', { name: 'Show its panel' }).click()
  await expect.poll(() => kept(gateway, ids[0]!)!['prop:part']).toBe('panel')
  await expect(field).toBeVisible()
  const [x, y, ...size] = xywh(gateway, ids[0]!) as [number, number, number, number]
  for (const [name, ...chosen] of [['Small', 320, 240], ['Large', 960, 640]] as const) {
    await more.click()
    await page.getByRole('menuitem', { name }).click()
    await expect.poll(() => xywh(gateway, ids[0]!)).toEqual([x, y, ...chosen])
    await page.keyboard.press('Control+z')
    await expect.poll(() => xywh(gateway, ids[0]!)).toEqual([x, y, ...size])
  }
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => xywh(gateway, ids[0]!)).toEqual([x + 1, y, ...size])
  await page.keyboard.press('Control+z')
  await expect.poll(() => xywh(gateway, ids[0]!)).toEqual([x, y, ...size])
  await more.click()
  await page.getByRole('menuitem', { name: 'Remove from the note' }).click()
  await expect.poll(() => appsOnCanvas(gateway)).toEqual([])
  await page.keyboard.press('Control+z')
  await expect.poll(() => appsOnCanvas(gateway)).toEqual(ids)
  // A key pressed before the menu has closed is the canvas's already, and what it did can be undone.
  await more.click()
  await page.getByRole('menuitem', { name: 'Small' }).click()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => xywh(gateway, ids[0]!)[0]).toBe(x + 1)
  await page.keyboard.press('Control+z')
  await expect.poll(() => xywh(gateway, ids[0]!)[0]).toBe(x)
  await context.close()
})

test('taken away by somebody else while it is in use, the keys are the canvas\'s from the next press', async ({ browser }) => {
  const { context, page, gateway, ids, tools, body, ...app } = await canvas(browser)
  await use(page, app)
  takeOut(gateway, ids[0]!)
  await expect(app.block).toHaveCount(0)
  const room = await box(body)
  await page.mouse.click(room.x + room.width - 30, room.y + 30)
  await page.keyboard.press('h')
  await expect(tools.getByRole('button', { name: 'Move around' })).toHaveAttribute('aria-pressed', 'true')
  await context.close()
})

test('an app in the page\'s card runs on the canvas, in front of everything until the card is covered or moved', async ({ browser, browserName }) => {
  const { context, page, gateway, appOf, inPage, doc } = await canvas(browser, { at: [], onPage: true })
  const app = appOf(inPage)
  await expect(app.field).toBeVisible()
  // The card, then the words in it, then the app.
  for (let press = 0; press < 2; press += 1) {
    await pressIn(page, app.block)
    await page.waitForTimeout(400)
  }
  const before = doc()
  await type(page, app.field, 'hvx', browserName)
  await inUse(app.room)
  await expect(app.field).toHaveValue(/hvx$/)
  expect(doc()).toBe(before)
  const card = page.locator('affine-edgeless-note').first()
  const layer = () => card.evaluate((element) => Number(element.style.zIndex))
  expect(await layer()).toBeGreaterThan(1000)
  const [id, { 'prop:xywh': at }] = Object.entries(gateway.live.doc.getMap('blocks').toJSON() as Record<string, Record<string, unknown>>).find(([, block]) => block['sys:flavour'] === 'affine:note')!
  const [x, y, width, height] = JSON.parse(String(at)) as number[]
  drawShape(gateway, [x! + width! - 50, y! + 20, 200, 200])
  await notInUse(app.room)
  expect(await layer()).toBeLessThan(1000)
  await use(page, app)
  setProp(gateway, id, 'xywh', `[${x! - 20},${y},${width},${height}]`)
  await notInUse(app.room)
  await context.close()
})

test('dropped on the canvas it stands where it was let go, whatever the zoom, and is selected', async ({ browser }) => {
  const { context, page, gateway, note, tools, body, appOf } = await canvas(browser, { at: [] })
  const outline = note.locator('.note-app-outline')
  for (const zooms of [0, 2, -5]) {
    for (let press = 0; press < Math.abs(zooms); press += 1) await tools.getByRole('button', { name: zooms > 0 ? 'Zoom in' : 'Zoom out' }).click()
    const room = await box(body)
    const to = { x: room.x + room.width * 0.6, y: room.y + 120 }
    await hold(page, inRail(page), to)
    await expect(outline).toBeVisible()
    const shown = await box(outline)
    await page.mouse.up()
    await expect(outline).toBeHidden()
    await expect.poll(() => appsOnCanvas(gateway).length).toBe(1)
    const id = appsOnCanvas(gateway)[0]!
    expect(xywh(gateway, id).slice(2)).toEqual([480, 360])
    const { block, field } = appOf(id)
    await expect(field).toBeVisible()
    const at = await box(block)
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(at[side] - shown[side]), side).toBeLessThan(3)
    expect(to.x - at.x).toBeGreaterThan(0)
    expect(to.y - at.y).toBeGreaterThan(0)
    await expect(handles(page).first()).toBeVisible()
    expect(order(gateway)).not.toContain('seed-box')
    await page.keyboard.press('Control+z')
    await expect.poll(() => appsOnCanvas(gateway)).toEqual([])
  }
  await context.close()
})

for (const where of ['left', 'right', 'foot', 'tabs', 'read only'] as const) {
  test(`let go at the ${where} of a canvas an app opens as it would anywhere, and the note is left alone`, async ({ browser }) => {
    const { context, page, gateway, note, body } = await canvas(browser, { at: [], role: where === 'read only' ? 'viewer' : 'owner' })
    const room = await box(body)
    await hold(page, inRail(page), { x: room.x + room.width / 2, y: room.y + 200 })
    await expect(note.locator('.note-app-outline:visible')).toHaveCount(where === 'read only' ? 0 : 1)
    const strip = await box(page.locator('[data-pane-tab-group]').first())
    await carry(page, { left: { x: room.x + 14, y: room.y + 250 }, right: { x: room.x + room.width - 14, y: room.y + 250 }, foot: { x: room.x + room.width / 2, y: room.y + room.height - 14 }, tabs: { x: strip.x + 260, y: strip.y + strip.height / 2 }, 'read only': { x: room.x + room.width / 2, y: room.y + 210 } }[where])
    await expect(note.locator('.note-app-outline:visible')).toHaveCount(0)
    await page.mouse.up()
    await expect(page.locator('[data-pane-tab-group]').getByText('Seed box').first()).toBeVisible()
    expect(appsOnCanvas(gateway)).toEqual([])
    await context.close()
  })
}

test('dragged by its handle out of the page on to the canvas and back, it is the same app, each way one step to undo', async ({ browser }) => {
  const { context, page, gateway, note, body, tools, inPage, appOf } = await canvas(browser, { at: [], onPage: true, apps: [{ id: 'seed-box', hasPanel: true }], source: BOTH })
  setProp(gateway, inPage, 'part', 'panel')
  setProp(gateway, inPage, 'width', 400)
  const before = order(gateway)
  const handle = note.locator('affine-drag-handle-widget .affine-drag-handle-container')
  const app = appOf(inPage)
  await expect(app.field).toBeVisible()
  await intoCard(page, note)
  const at = await box(app.block)
  await page.mouse.move(at.x + 60, at.y + 12, { steps: 4 })
  await expect(handle).toBeVisible()
  const grip = await box(handle)
  const room = await box(body)
  const to = { x: room.x + room.width - 420, y: room.y + 90 }
  await page.mouse.move(grip.x + grip.width / 2, grip.y + Math.min(grip.height / 2, 12))
  await page.mouse.down()
  await carry(page, to)
  // The picture of it that is dragged along is no second app.
  await expect(page.locator('iframe[data-app-frame]')).toHaveCount(1)
  await page.mouse.up()
  await expect.poll(() => appsOnCanvas(gateway)).toEqual([inPage])
  expect(order(gateway)).toEqual(before.filter((one) => one !== 'seed-box'))
  const there = kept(gateway, inPage)!
  expect(there).toMatchObject({ 'prop:app': 'seed-box', 'prop:path': '/', 'prop:part': 'panel' })
  expect(Object.keys(there)).not.toContain('prop:style')
  expect(xywh(gateway, inPage).slice(2)).toEqual([400, 300])
  const now = await box(app.block)
  expect(Math.abs(now.x - to.x)).toBeLessThan(6)
  await expect(handles(page).first()).toBeVisible()
  await tools.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => order(gateway)).toEqual(before)
  expect(xywh(gateway, inPage)).toEqual([0, 0, 0, 0])
  await tools.getByRole('button', { name: 'Redo' }).click()
  await expect.poll(() => appsOnCanvas(gateway)).toEqual([inPage])
  // And back between two lines.
  await expect(app.field).toBeVisible()
  await app.block.locator('[data-note-app-bar]').click({ position: { x: 90, y: 10 } })
  await expect(handle).toBeVisible()
  const held = await box(handle)
  const words = await box(note.getByText('Mend the cold frame'))
  await page.mouse.move(held.x + held.width / 2, held.y + 8)
  await page.mouse.down()
  await carry(page, { x: words.x + 20, y: words.y + words.height - 2 })
  await page.mouse.up()
  await expect.poll(() => order(gateway)).toContain('seed-box')
  expect(appsOnCanvas(gateway)).toEqual([])
  expect(xywh(gateway, inPage)).toEqual([0, 0, 0, 0])
  expect(kept(gateway, inPage)).toMatchObject({ 'prop:width': 400, 'prop:height': 300, 'prop:part': 'panel' })
  await context.close()
})

test('a picture dragged on to the canvas together with an app stands below it', async ({ browser, browserName }) => {
  test.skip(browserName === 'chromium', 'there the editor shows no handle on a canvas after Shift and an arrow, whatever is selected')
  const { context, page, gateway, note, body, inPage, appOf } = await canvas(browser, { at: [], onPage: true, markdown: 'A bed.\n\n![The bed](https://pictures.example.com/bed.png)\n\nOrder seed potatoes' })
  const app = appOf(inPage)
  await expect(app.field).toBeVisible()
  await intoCard(page, note)
  await app.block.locator('[data-note-app-bar]').click({ position: { x: 90, y: 10 } })
  await page.waitForTimeout(150)
  await page.keyboard.press('Shift+ArrowDown')
  await page.waitForTimeout(150)
  const at = await box(app.block)
  await page.mouse.move(at.x + 60, at.y + 12, { steps: 4 })
  const handle = note.locator('affine-drag-handle-widget .affine-drag-handle-container')
  await expect(handle).toBeVisible()
  const grip = await box(handle)
  const room = await box(body)
  await page.mouse.move(grip.x + grip.width / 2, grip.y + Math.min(grip.height / 2, 12))
  await page.mouse.down()
  await carry(page, { x: room.x + room.width - 420, y: room.y + 90 })
  await page.mouse.up()
  await expect.poll(() => appsOnCanvas(gateway)).toEqual([inPage])
  const picture = () => Object.values(gateway.live.doc.getMap('blocks').toJSON() as Record<string, Record<string, unknown>>).find((block) => block['sys:flavour'] === 'affine:image')!
  const place = (xywh: unknown) => JSON.parse(String(xywh)) as [number, number, number, number]
  await expect.poll(() => place(picture()['prop:xywh'])[2]).toBeGreaterThan(0)
  const [[appX, appY, , appHeight], [x, y]] = [place(kept(gateway, inPage)!['prop:xywh']), place(picture()['prop:xywh'])]
  expect(Math.abs(x - appX)).toBeLessThan(2)
  expect(y).toBeGreaterThanOrEqual(appY + appHeight)
  await context.close()
})

/** Copies, cuts and pastes, and what was copied. */
async function clipboard(page: Page) {
  // No engine lets a test read what was copied in the same way, and WebKit under test copies nothing from the keyboard here.
  await page.evaluate(() => {
    const copied: Record<string, string> = {}
    Object.assign(window, { copied })
    const write = async (items: ClipboardItem[]) => { for (const item of items) for (const type of item.types) copied[type] = await (await item.getType(type)).text() }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
  })
  const send = (type: 'copy' | 'cut' | 'paste', html = '') => page.evaluate(([type, html]) => {
    const event = new ClipboardEvent(type!, { bubbles: true, cancelable: true, composed: true })
    const data = new DataTransfer()
    if (html) data.setData('text/html', html)
    Object.defineProperty(event, 'clipboardData', { value: data })
    document.activeElement!.dispatchEvent(event)
  }, [type, html])
  const copied = async () => {
    const html = () => page.evaluate(() => (window as unknown as { copied: Record<string, string> }).copied['text/html'] ?? '')
    await expect.poll(html).toContain('data-blocksuite-snapshot')
    return html()
  }
  return { send, copied }
}

test('dragged out of a frame into the text it is the frame\'s no longer, and takes its arrow with it, as one step to undo', async ({ browser }) => {
  const { context, page, gateway, ids, note, tools, ...app } = await canvas(browser)
  const [x, y, width, height] = xywh(gateway, ids[0]!) as [number, number, number, number]
  const at = await box(app.block)
  await tools.getByRole('button', { name: 'Frame' }).click()
  await drag(page, { x: at.x - 30, y: at.y - 40 }, { x: at.width + 60, y: at.height + 70 })
  const blocks = () => gateway.live.doc.getMap('blocks').toJSON() as Record<string, Record<string, unknown>>
  const frame = () => Object.values(blocks()).find((one) => one['sys:flavour'] === 'affine:frame')
  const inFrame = () => Object.keys((frame()?.['prop:childElementIds'] ?? {}) as object)
  await expect.poll(inFrame).toEqual(ids)
  const arrow = drawArrow(gateway, ids[0]!, [x + width + 200, y + height / 2])
  const arrows = () => JSON.stringify(Object.values(blocks()).find((one) => one['sys:flavour'] === 'affine:surface')!['prop:elements']).includes(arrow)
  await expect.poll(arrows).toBe(true)
  await page.mouse.click(5, 400)
  const intoText = async () => {
    await app.block.locator('[data-note-app-bar]').click({ position: { x: 90, y: 10 } })
    // Its inner part: the corner that resizes the app lies over the rest.
    const grip = note.locator('affine-drag-handle-widget .affine-drag-handle-grabber')
    await expect(grip).toBeVisible()
    await page.waitForTimeout(700)
    const held = await box(grip)
    const words = await box(note.getByText('Mend the cold frame'))
    await page.mouse.move(held.x + 7, held.y + 12)
    await page.mouse.down()
    await carry(page, { x: words.x + 20, y: words.y + words.height - 2 })
    await page.mouse.up()
    await expect.poll(() => order(gateway)).toContain('seed-box')
  }
  await intoText()
  expect(inFrame()).toEqual([])
  expect(arrows()).toBe(false)
  await tools.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => appsOnCanvas(gateway)).toEqual(ids)
  expect(inFrame()).toEqual(ids)
  expect(arrows()).toBe(true)
  await tools.getByRole('button', { name: 'Redo' }).click()
  await expect.poll(() => order(gateway)).toContain('seed-box')
  // What is done to the frame is done to what is in it.
  const title = await box(note.locator('affine-frame-title').first())
  await page.mouse.click(title.x + title.width / 2, title.y + title.height / 2)
  await expect(handles(page).first()).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(700)
  expect(xywh(gateway, ids[0]!)).toEqual([0, 0, 0, 0])
  await page.keyboard.press('Delete')
  await expect.poll(frame).toBeUndefined()
  expect(order(gateway)).toContain('seed-box')
  await context.close()
})

test('an edge of an app in a card goes as far as the pointer, whatever the zoom', async ({ browser }) => {
  const { context, page, gateway, note, tools, inPage, appOf } = await canvas(browser, { at: [], onPage: true })
  setProp(gateway, inPage, 'width', 400)
  for (let press = 0; press < 2; press += 1) await tools.getByRole('button', { name: 'Zoom out' }).click()
  await page.waitForTimeout(300)
  await intoCard(page, note)
  const { block, room } = appOf(inPage)
  const was = await box(room)
  const zoom = was.width / 400
  expect(zoom).toBeLessThan(0.9)
  const corner = await box(block.locator('[data-edge="corner"]'))
  await drag(page, { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }, { x: 30, y: 40 })
  await expect.poll(async () => Math.round((await box(room)).height - was.height)).toBe(40)
  await expect.poll(() => Math.abs(Number(kept(gateway, inPage)!['prop:width']) - (400 + 30 / zoom))).toBeLessThan(2)
  await expect.poll(() => Math.abs(Number(kept(gateway, inPage)!['prop:height']) - (300 + 40 / zoom))).toBeLessThan(2)
  await context.close()
})

test('an app that is locked is neither resized nor removed from its menu', async ({ browser }) => {
  const { context, page, gateway, ids, block } = await canvas(browser, { props: { lockedBySelf: true } })
  await block.getByRole('button', { name: 'More for Seed box' }).click()
  for (const name of ['Small', 'Medium', 'Large', 'Remove from the note']) await expect(page.getByRole('menuitem', { name })).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  setProp(gateway, ids[0]!, 'lockedBySelf', false)
  await block.getByRole('button', { name: 'More for Seed box' }).click()
  await page.getByRole('menuitem', { name: 'Small' }).click()
  await expect.poll(() => xywh(gateway, ids[0]!).slice(2)).toEqual([320, 240])
  await context.close()
})

test('a copy of it on the canvas is the same app at the same size, one cut comes back, and one that is not plain is left out', async ({ browser }) => {
  const { context, page, gateway, ids, block } = await canvas(browser)
  const { send, copied } = await clipboard(page)
  await pressIn(page, block)
  await expect(handles(page).first()).toBeVisible()
  await send('copy')
  const html = await copied()
  await send('paste', html)
  await expect.poll(() => appsOnCanvas(gateway).length).toBe(2)
  const copy = appsOnCanvas(gateway).find((id) => id !== ids[0])!
  expect(xywh(gateway, copy).slice(2)).toEqual([480, 360])
  expect(kept(gateway, copy)).toMatchObject({ 'prop:app': 'seed-box', 'prop:part': 'page' })
  await send('cut')
  await expect.poll(() => appsOnCanvas(gateway)).toEqual(ids)
  await send('paste', html)
  await expect.poll(() => appsOnCanvas(gateway).length).toBe(2)
  const packed = /data-blocksuite-snapshot='([^']+)'/.exec(html)![1]!
  const other = compressToEncodedURIComponent(decompressFromEncodedURIComponent(packed).replaceAll('seed-box', '../other'))
  expect(other).not.toBe(packed)
  await send('paste', html.replace(packed, other))
  await send('paste', html)
  await expect.poll(() => appsOnCanvas(gateway).length).toBe(3)
  expect(appsOnCanvas(gateway).map((id) => kept(gateway, id)!['prop:app'])).toEqual(['seed-box', 'seed-box', 'seed-box'])
  await context.close()
})

test('an app in a frame of the canvas goes with the frame in a cut, and is pasted in it, and runs', async ({ browser }) => {
  const { context, page, gateway, ids, tools, appOf, block } = await canvas(browser)
  const { send, copied } = await clipboard(page)
  const at = await box(block)
  await tools.getByRole('button', { name: 'Frame' }).click()
  await drag(page, { x: at.x - 30, y: at.y - 40 }, { x: at.width + 60, y: at.height + 70 })
  const frames = () => Object.entries(gateway.live.doc.getMap('blocks').toJSON() as Record<string, Record<string, unknown>>).filter(([, one]) => one['sys:flavour'] === 'affine:frame')
  const within = () => frames().map(([, one]) => Object.keys((one['prop:childElementIds'] ?? {}) as object))
  await expect.poll(within).toEqual([ids])
  await expect(handles(page).first()).toBeVisible()
  await send('cut')
  await expect.poll(frames).toEqual([])
  expect(appsOnCanvas(gateway)).toEqual([])
  await send('paste', await copied())
  await expect.poll(() => appsOnCanvas(gateway).length).toBe(1)
  await expect.poll(within).toEqual([appsOnCanvas(gateway)])
  const back = appsOnCanvas(gateway)[0]!
  expect(xywh(gateway, back).slice(2)).toEqual([480, 360])
  expect(kept(gateway, back)).toMatchObject({ 'prop:app': 'seed-box', 'prop:part': 'page' })
  const app = appOf(back)
  await expect(app.field).toBeVisible()
  await page.mouse.click(5, 400)
  await use(page, app)
  await context.close()
})

test('somebody who can only read the note uses the app, and cannot move or change it', async ({ browser, browserName }) => {
  const { context, page, doc, appOf, inPage, ...app } = await canvas(browser, { role: 'viewer', onPage: true })
  const before = doc()
  for (const one of [app, appOf(inPage)]) {
    await expect(one.block.getByRole('button', { name: /^More/ })).toHaveCount(0)
    await pressIn(page, one.block)
    await inUse(one.room)
    await type(page, one.field, 'ok', browserName)
    await expect(one.field).toHaveValue('ok')
    await page.keyboard.press('Escape')
    await notInUse(one.room)
    await page.keyboard.press('Enter')
    await inUse(one.room)
    await page.keyboard.press('Escape')
    await notInUse(one.room)
    // A drag from its middle moves the canvas, and uses nothing.
    const at = await box(one.block)
    await drag(page, { x: at.x + at.width / 2, y: at.y + at.height / 2 }, { x: 60, y: 50 })
    await expect.poll(async () => Math.round((await box(one.block)).x - at.x)).toBe(60)
    await page.waitForTimeout(300)
    await notInUse(one.room)
  }
  const at = await box(app.block)
  await drag(page, { x: at.x + 60, y: at.y + 10 }, { x: 60, y: 60 })
  await page.waitForTimeout(200)
  expect(doc()).toBe(before)
  await context.close()
})

test('an app is a canvas\'s, so the sidebar and the tab show the canvas\'s icon while one is on it', async ({ browser }) => {
  test.setTimeout(120_000)
  // A note of the gateway's own, as it is the gateway that says what the lists show.
  const { context, page, errors } = await openApp(browser, { person: true })
  await serveApps(page)
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
  await newOwnNote(page)
  const note = page.locator('[data-note-tab]').filter({ visible: true })
  await expect(note).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await note.getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Seed shelf')
  const id = new URL(page.url()).pathname.split('/').at(-1)!
  const icons = [page.locator(`[data-note-row="people/${id}"] [data-note-icon]`), page.getByRole('tab', { name: 'Seed shelf' }).locator('[data-note-icon]')]
  const shown = async (look: 'page' | 'canvas') => { for (const icon of icons) await expect(icon).toHaveAttribute('data-note-icon', look, { timeout: 15_000 }) }
  await shown('page')
  await note.getByRole('button', { name: 'Show as canvas' }).click()
  await expect(note.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible()
  const room = await box(note.locator('[data-note-body]'))
  await hold(page, inRail(page), { x: room.x + room.width * 0.6, y: room.y + 120 })
  await page.mouse.up()
  const block = note.locator('note-app-on-canvas')
  await expect(block.locator('iframe[data-app-frame]')).toBeVisible()
  await shown('canvas')
  await page.reload({ waitUntil: 'networkidle' })
  await shown('canvas')
  await expect(note).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await note.getByRole('button', { name: 'Show as canvas' }).click()
  await block.getByRole('button', { name: /^More/ }).click()
  await page.getByRole('menuitem', { name: 'Remove from the note' }).click()
  await expect(block).toHaveCount(0)
  await shown('page')
  expect(errors.filter((error) => !error.includes('sandboxed') && !/^\S*\/api\/\S+ due to access control checks\.$/.test(error))).toEqual([])
  await context.close()
})

test('what is selected in an app in use stays selected, and is typed over', async ({ browser, browserName }) => {
  const { context, page, doc, ...app } = await canvas(browser)
  await use(page, app)
  await type(page, app.field, 'early leeks', browserName)
  const before = doc()
  const at = await box(app.field)
  await drag(page, { x: at.x + at.width - 4, y: at.y + at.height / 2 }, { x: -at.width, y: 0 })
  await expect.poll(() => app.field.evaluate((field: HTMLInputElement) => field.selectionEnd! - field.selectionStart!)).toBe('early leeks'.length)
  await inUse(app.room)
  await page.keyboard.type('kale')
  await expect(app.field).toHaveValue('kale')
  expect(doc()).toBe(before)
  await context.close()
})

for (const which of ['the canvas', 'the page\'s card'] as const) {
  test(`on a phone an app on ${which} is its name and a way to its own tab`, async ({ browser, browserName }) => {
    test.skip(browserName === 'firefox', 'Firefox cannot be made to stand in for a phone.')
    const { context, page, note, appOf, ids, inPage } = await canvas(browser, { phone: true, at: [[-700, 500, 480, 360]], onPage: true })
    const { block } = appOf(which === 'the canvas' ? ids[0]! : inPage)
    await expect(block).toContainText('Seed box')
    await expect(note.locator('iframe[data-app-frame]')).toHaveCount(0)
    await expect(block.getByRole('button')).toHaveText(['Open'])
    // All of the box below the name opens it, and not the word alone.
    const open = block.getByRole('button', { name: 'Open' })
    const [all, room] = [await box(open), await box(block)]
    expect(all.width).toBeGreaterThan(room.width * 0.95)
    await page.touchscreen.tap(all.x + all.width * 0.9, all.y + all.height * 0.8)
    await expect(page).toHaveURL(/\/apps\/seed-box/)
    await context.close()
  })
}

test('on a phone a finger moves the canvas from wherever it starts, on a card or an app as well, and opens nothing', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium takes a finger that moves from a test.')
  const { context, page, note, appOf, ids, inPage } = await canvas(browser, { phone: true, at: [[-700, 500, 480, 360]], onPage: true })
  const touch = await context.newCDPSession(page)
  for (const start of [note.getByText('Order seed potatoes'), appOf(inPage).block, appOf(ids[0]!).block]) {
    const at = await box(start)
    const from = { x: at.x + at.width / 2, y: at.y + at.height * 0.7 }
    const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', by = 0) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: from.x + by / 2, y: from.y + by }] })
    await finger('touchStart')
    for (const by of [10, 20, 30, 40, 50, 60]) await finger('touchMove', by)
    await finger('touchEnd')
    await expect.poll(async () => Math.round((await box(start)).y - at.y)).toBe(60)
  }
  await expect(page).toHaveURL(new RegExp(`/notes/people/${ID}`))
  await context.close()
})
