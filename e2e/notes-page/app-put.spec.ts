/** Putting a custom app in a note: dragged from the rail between two lines, or from the `/` menu. */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { intoNotes, open as openApp, sidebar } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'
import { emptyPage, onCanvas, order, putApp, serveApps } from './app-notes'
import { ID, open, standIn, type Sample } from './notes-page'

const APPS = [{ id: 'seed-box' }, { id: 'rain-log', name: 'Rain log', hasPage: false, hasPanel: true, icon: { svg: true } }, { id: 'old-one', name: 'Old one', enabled: false }, { id: 'big-list', name: 'The "big" list' }, { id: 'pdf-maker', name: 'PDF' }, { id: 'no-name', name: '' }]

async function note(browser: Browser, { at, source, empty, ...sample }: Partial<Sample> & { at?: number; source?: string; empty?: boolean } = {}) {
  const { context, page } = await open(browser)
  await serveApps(page, APPS, source)
  await page.route('**/api/apps/*/icon.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 4h16v16H4z"/></svg>' }))
  const gateway = await standIn(page, sample)
  if (empty) emptyPage(gateway)
  if (at !== undefined) putApp(gateway, {}, at)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  const tab = page.locator(`[data-note-tab="${ID}"]`)
  await expect(tab).toHaveAttribute('data-note-ready', 'true')
  const item = page.getByRole('navigation').getByRole('button', { name: 'Seed box' }).or(page.getByRole('navigation').getByRole('link', { name: 'Seed box' })).first()
  return { context, page, gateway, tab, item, body: tab.locator('[data-note-body]'), line: page.locator('.affine-drop-indicator:visible') }
}

const box = async (at: ReturnType<Page['locator']>) => (await at.boundingBox())!

/** Goes there and moves a little more: a browser under test says what is held over only as the pointer moves. */
async function carry(page: Page, to: { x: number; y: number }) {
  await page.mouse.move(to.x, to.y, { steps: 8 })
  for (const by of [1, 2, 0]) await page.mouse.move(to.x + by, to.y)
  await page.waitForTimeout(250)
}

/** Takes the item from the rail and holds it at a place. */
async function hold(page: Page, item: ReturnType<Page['locator']>, to: { x: number; y: number }) {
  const from = await box(item)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 6, { steps: 3 })
  await carry(page, to)
}

test('an app dragged between two lines goes there, with a line that shows where, and is one step to undo', async ({ browser }) => {
  const { context, page, gateway, tab, item, line } = await note(browser)
  const before = order(gateway)
  const words = await box(tab.getByText('Mend the cold frame'))
  let changes = 0
  gateway.live.doc.on('update', () => { changes += 1 })
  await hold(page, item, { x: words.x + 40, y: words.y + words.height - 2 })
  await expect(line).toHaveCount(1)
  const shown = await box(line)
  expect(shown.y).toBeGreaterThan(words.y + words.height - 6)
  expect(shown.y).toBeLessThan(words.y + words.height + 12)
  expect(changes).toBe(0)
  await page.mouse.up()
  const at = before.indexOf('Mend the cold frame') + 1
  await expect.poll(() => order(gateway)).toEqual([...before.slice(0, at), 'seed-box', ...before.slice(at)])
  expect(changes).toBe(1)
  await expect(line).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(ID))
  const field = tab.locator('iframe[data-app-frame]').contentFrame().locator('iframe').contentFrame().getByLabel('Field')
  await expect(field).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect.poll(() => order(gateway)).toEqual(before)
  await context.close()
})

test('let go in the margin or below the words it goes to that height, and into a note with nothing in it', async ({ browser }) => {
  const first = await note(browser)
  const before = order(first.gateway)
  const [body, words] = [await box(first.body), await box(first.tab.getByText('Order seed potatoes'))]
  await hold(first.page, first.item, { x: body.x + 70, y: words.y + 3 })
  await first.page.mouse.up()
  const at = before.indexOf('Order seed potatoes')
  await expect.poll(() => order(first.gateway)).toEqual([...before.slice(0, at), 'seed-box', ...before.slice(at)])
  await hold(first.page, first.item, { x: body.x + body.width / 2, y: body.y + body.height - 70 })
  await first.page.mouse.up()
  await expect.poll(() => order(first.gateway).at(-1)).toBe('seed-box')
  await first.context.close()
  const empty = await note(browser, { markdown: '' })
  const room = await box(empty.body)
  await hold(empty.page, empty.item, { x: room.x + room.width / 2, y: room.y + 300 })
  await empty.page.mouse.up()
  await expect.poll(() => order(empty.gateway)).toContain('seed-box')
  await empty.context.close()
})

test('near the sides and the foot of a note, and on the tabs, it opens there and the note is left alone', async ({ browser }) => {
  for (const where of ['left', 'right', 'foot', 'tabs'] as const) {
    const { context, page, gateway, tab, item, body, line } = await note(browser)
    const before = order(gateway)
    const room = await box(body)
    // Through the middle of the note first, which would have taken it.
    await hold(page, item, { x: room.x + room.width / 2, y: room.y + 200 })
    await expect(line).toHaveCount(1)
    const strip = await box(page.locator('[data-pane-tab-group]').first())
    const to = { left: { x: room.x + 14, y: room.y + 250 }, right: { x: room.x + room.width - 14, y: room.y + 250 }, foot: { x: room.x + room.width / 2, y: room.y + room.height - 14 }, tabs: { x: strip.x + 260, y: strip.y + strip.height / 2 } }[where]
    await carry(page, to)
    await expect(line, where).toHaveCount(0)
    await page.mouse.up()
    await expect(page.locator('[data-pane-tab-group]').getByText('Seed box').first(), where).toBeVisible()
    await expect(page.locator('[data-pane-tab-group]'), where).toHaveCount(where === 'tabs' ? 1 : 2)
    expect(order(gateway)).toEqual(before)
    if (where !== 'tabs') await expect(tab).toBeVisible()
    await context.close()
  }
})

test('a note that can only be read takes none', async ({ browser }) => {
  const { context, page, gateway, item, body, line } = await note(browser, { role: 'viewer' })
  const before = order(gateway)
  const room = await box(body)
  await hold(page, item, { x: room.x + room.width / 2, y: room.y + 200 })
  await expect(line).toHaveCount(0)
  await page.mouse.up()
  await expect(page.locator('[data-pane-tab-group]').getByText('Seed box').first()).toBeVisible()
  expect(order(gateway)).toEqual(before)
  await context.close()
})

test('the / menu has the apps before the dates, puts one below the line, and in place of an empty one', async ({ browser }) => {
  const { context, page, gateway, tab } = await note(browser)
  const errors: string[] = []
  page.on('pageerror', (error) => { if (!error.message.includes('sandboxed')) errors.push(error.message) })
  const before = order(gateway)
  await tab.getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' /')
  const groups = page.locator('.slash-menu-group-name')
  const named = await groups.allTextContents()
  expect(named.indexOf('Your apps')).toBe(named.indexOf('Content & Media') + 1)
  expect(named.indexOf('Date')).toBeGreaterThan(named.indexOf('Your apps'))
  const entry = (name: string) => page.locator('.slash-menu').getByText(name, { exact: true })
  await expect(entry('Rain log')).toHaveCount(1)
  await expect(entry('Old one')).toHaveCount(0)
  for (const name of ["The 'big' list", 'PDF', 'no-name']) await expect(entry(name), name).toHaveCount(1)
  for (let down = 0; down < await page.locator('.slash-menu icon-button').count(); down += 1) await page.keyboard.press('ArrowDown')
  expect(errors).toEqual([])
  for (const name of ['Seed box', 'Rain log']) {
    const icon = page.locator('.slash-menu icon-button', { has: page.getByText(name, { exact: true }) }).locator('svg, [data-app-icon]').first()
    await icon.scrollIntoViewIfNeeded()
    expect((await box(icon)).width, name).toBe(18)
  }
  await page.keyboard.type('seed')
  await page.keyboard.press('Enter')
  await expect.poll(() => order(gateway)).toEqual([...before.slice(0, -1), expect.stringMatching(/^Ask about the water butt\. ?$/), 'seed-box'])
  await tab.getByText('Beans go by').click()
  // The editor learns where the caret is a moment after the browser does.
  for (const key of ['End', 'Enter']) {
    await page.waitForTimeout(150)
    await page.keyboard.press(key)
  }
  await page.waitForTimeout(150)
  await page.keyboard.type('/rain')
  await expect(entry('Rain log')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect.poll(() => order(gateway).slice(0, 3)).toEqual([before[0], 'rain-log', before[1]])
  await context.close()
})

test('a selected block goes up and down by the keys, an app as well, each one step to undo', async ({ browser }) => {
  const { context, page, gateway, tab } = await note(browser, { markdown: 'First line.\n\n- Order seed potatoes\n\n## Later\n\nLast line.', at: 2 })
  const before = order(gateway)
  const field = tab.locator('iframe[data-app-frame]').contentFrame().locator('iframe').contentFrame().getByLabel('Field')
  await expect(field).toBeVisible()
  const press = async (keys: string) => {
    await page.waitForTimeout(150)
    await page.keyboard.press(keys)
  }
  for (const words of ['Order seed potatoes', 'Later', 'Last line.', 'seed-box']) {
    const at = before.indexOf(words)
    const rest = before.filter((one) => one !== words)
    const moved = (to: number) => [...rest.slice(0, to), words, ...rest.slice(to)]
    await (words === 'seed-box' ? field : tab.getByText(words, { exact: true })).click()
    await press('Escape')
    await press('Control+Alt+ArrowUp')
    await expect.poll(() => order(gateway), words).toEqual(moved(at - 1))
    if (at > 1) {
      await press('Control+Shift+ArrowUp')
      await expect.poll(() => order(gateway), words).toEqual(moved(at - 2))
      await press('Control+Alt+ArrowDown')
      await expect.poll(() => order(gateway), words).toEqual(moved(at - 1))
      await press('Control+z')
      await expect.poll(() => order(gateway), words).toEqual(moved(at - 2))
      await press('Control+z')
      await expect.poll(() => order(gateway), words).toEqual(moved(at - 1))
    }
    // No shortcut of the dashboard's: the block still has the keys.
    await press('n')
    await expect(page).toHaveURL(new RegExp(ID))
    await press('Control+z')
    await expect.poll(() => order(gateway), words).toEqual(before)
  }
  await context.close()
})

test('a selected list item goes with what is under it, selected as well', async ({ browser }) => {
  const { context, page, gateway, tab } = await note(browser, { markdown: 'First line.\n\n- Order seeds\n  - Kale\n\nLast line.', at: 3 })
  await tab.getByText('Order seeds', { exact: true }).click()
  for (const keys of ['Escape', 'Shift+ArrowDown', 'Control+Alt+ArrowUp']) {
    await page.waitForTimeout(150)
    await page.keyboard.press(keys)
  }
  await expect.poll(() => order(gateway)).toEqual(['Order seeds', 'First line.', 'Last line.', 'seed-box'])
  await expect(tab.getByText('Kale', { exact: true })).toBeVisible()
  await context.close()
})

const DRAWN = `import { Card, React } from '@hundredfold/app'
const e = React.createElement
const cards = (count, width) => Array.from({ length: count }, (_, at) => e(Card, { key: at, style: { width } }, 'Card ' + (at + 1)))
const inside = (style, children) => e('div', { style: { display: 'flex', ...style } }, children)
export default () => `
const COLUMN = "{ flexDirection: 'column', gap: 16 }"
for (const [what, drawn, foot, corners] of [
  ['a card alone', "e(Card, null, 'Card 1')", true, false],
  ['one card in a column', `inside(${COLUMN}, cards(1))`, true, false],
  ['two cards in a column', `inside(${COLUMN}, cards(2))`, true, true],
  ['a card with room round it', "inside({ flexDirection: 'column', padding: 16 }, cards(1))", 16, true],
  ['a card that stops short', "e(Card, { style: { maxHeight: 90 } }, 'Card 1')", false, true],
  ['cards in a row', "inside({}, cards(2, 120))", false, true],
  ['more cards than there is room for', `inside(${COLUMN}, cards(12))`, false, true],
] as const) test(`the last card of an app in a note: ${what}`, async ({ browser }) => {
  const { context, tab } = await note(browser, { at: 1, source: DRAWN + drawn })
  const last = tab.locator('iframe[data-app-frame]').contentFrame().locator('iframe').contentFrame().locator('[data-slot=card]').last()
  await expect(last).toBeVisible()
  const frame = await box(tab.locator('iframe[data-app-frame]'))
  const below = async () => { const { y, height } = await box(last); return Math.round(frame.y + frame.height - y - height) }
  if (foot === false) await expect.poll(below).not.toBe(0)
  else await expect.poll(below).toBe(foot === true ? 0 : foot)
  await expect.poll(() => last.evaluate((card) => getComputedStyle(card).borderRadius !== '0px')).toBe(corners)
  if (what === 'cards in a row') expect(Math.round((await box(last)).width)).toBe(120)
  if (what.startsWith('more')) {
    await last.scrollIntoViewIfNeeded()
    expect((await box(last)).y).toBeLessThan(frame.y + frame.height)
  }
  await context.close()
})

test('a card keeps the width it asks for when the app turns its column into a row', async ({ browser }) => {
  const turns = `() => {
  const [row, setRow] = React.useState(false)
  const turn = e('button', { onClick: () => setRow(true) }, 'Side by side')
  return inside({ flexDirection: row ? 'row' : 'column' }, e(Card, { style: { width: row ? 120 : undefined } }, turn))
}`
  const { context, tab } = await note(browser, { at: 1, source: DRAWN.replace(/\(\) => $/, '') + turns })
  const app = tab.locator('iframe[data-app-frame]').contentFrame().locator('iframe').contentFrame()
  const width = async () => Math.round((await box(app.locator('[data-slot=card]'))).width)
  await expect.poll(width).toBeGreaterThan(400)
  await app.getByRole('button', { name: 'Side by side' }).click()
  await expect.poll(() => app.locator('[data-slot=card]').evaluate((card) => getComputedStyle(card.parentElement!).flexDirection)).toBe('row')
  await expect.poll(width).toBe(120)
  await context.close()
})

test('a page with nothing left on it shows a line and takes an app there, and not into a card of the canvas', async ({ browser }) => {
  const { context, page, gateway, item, body, line } = await note(browser, { empty: true })
  const room = await box(body)
  await hold(page, item, { x: room.x + room.width / 2, y: room.y + 300 })
  await expect(line).toHaveCount(1)
  const shown = await box(line)
  expect(shown.y).toBeGreaterThan(room.y)
  await page.mouse.up()
  await expect.poll(() => order(gateway)).toContain('seed-box')
  expect(onCanvas(gateway)).toEqual([])
  await context.close()
})

test('an app an agent writes in the text runs in the open note by itself, and goes when the agent takes it out', async ({ browser, browserName }) => {
  test.setTimeout(120_000)
  // A new one each time: an app that an earlier run turned on stays on.
  const app = `seed-count-${Date.now().toString(36)}`
  const folder = path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'apps', app)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'app.tsx'), `import { React } from '@hundredfold/app'
export const meta = { name: 'Seed count', version: '0.1.0' }
export const Page = () => React.createElement('input', { 'aria-label': 'Packets' })
export default Page
`)
  const { context, page, chat, errors } = await openApp(browser, { person: true })
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  const tab = page.locator('[data-note-tab]').filter({ visible: true })
  await expect(tab).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tab.getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type('Seed list')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Count the packets.')
  await expect(tab.locator('[data-note-saving]')).toHaveText('Saved')
  const note = `people/${new URL(page.url()).pathname.split('/').at(-1)}.md`
  const agent = noteTools(chat)
  await agent.start()
  const read = async () => {
    const answer = await agent.call('read_note', { path: note })
    expect(answer.refused, answer.text).toBe(false)
    return JSON.parse(answer.text).note as { revision: string; body: string }
  }
  const save = async (change: { body: string } | { append: string }) => {
    const answer = await agent.call('update_note', { path: note, expectedRevision: (await read()).revision, ...change })
    expect(answer.refused, answer.text).toBe(false)
  }
  await save({ append: `\`\`\`app\n${app}\n\`\`\`` })
  // An app starts turned off. Turned on, it runs in the note that is open.
  await expect(tab.getByText('This app is off.')).toBeVisible()
  expect(await page.evaluate(async (id) => (await fetch(`/api/apps/${id}/enabled`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status, app)).toBe(200)
  const field = tab.locator('iframe[data-app-frame]').contentFrame().locator('iframe').contentFrame().getByLabel('Packets')
  await expect(field).toBeVisible({ timeout: 20_000 })
  await field.click()
  // Firefox gives the app the keyboard and, on any page, its field only at the next press.
  if (browserName === 'firefox') {
    await page.waitForTimeout(300)
    await field.click()
  }
  await page.keyboard.type('12')
  // What is written around it leaves it running, with what was typed in it.
  await save({ append: 'Then order more.' })
  await expect(tab.getByText('Then order more.')).toBeVisible()
  await expect(field).toHaveValue('12')
  const { body } = await read()
  expect(body).toContain(`\`\`\`app\n${app}\n\`\`\``)
  await save({ body: body.replace(`\`\`\`app\n${app}\n\`\`\`\n`, '') })
  await expect(tab.locator('iframe[data-app-frame]')).toHaveCount(0)
  await expect(tab.getByText('Then order more.')).toBeVisible()
  agent.stop()
  // What the tests themselves run in every page, which an app's own may not do, and WebKit's word for a request cut off as its page is left.
  expect(errors.filter((error) => !error.includes('sandboxed') && !/^\S*\/api\/\S+ due to access control checks\.$/.test(error))).toEqual([])
  await context.close()
})

test('a note with an app on its page opens its canvas and comes back with the app there', async ({ browser }) => {
  const { context, page, gateway, tab } = await note(browser, { at: 1 })
  const frame = tab.locator('iframe[data-app-frame]')
  await expect(frame).toHaveCount(1)
  await expect(tab.locator('[data-note-canvas-row]')).toHaveCount(0)
  const before = order(gateway)
  await tab.getByRole('button', { name: 'Show as canvas' }).click()
  await expect(tab.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible()
  // On the canvas it keeps its room in the page's card, and runs on the page alone.
  await expect(tab.locator('affine-edgeless-note note-app')).toHaveCount(1)
  await expect(frame).toHaveCount(0)
  if (process.env.HUNDREDFOLD_VERIFY_SHOTS) await page.screenshot({ path: `${process.env.HUNDREDFOLD_VERIFY_SHOTS}/canvas-app-in-card.png` })
  await tab.getByRole('button', { name: 'Show as page' }).click()
  await expect(frame).toHaveCount(1)
  await expect(frame.contentFrame().locator('iframe').contentFrame().getByLabel('Field')).toBeVisible()
  expect(order(gateway)).toEqual(before)
  await context.close()
})
