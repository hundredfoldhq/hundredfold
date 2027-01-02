// A custom app in a note from start to end, on a real gateway that asks who is there: the person whose note it is, somebody
// they invite, and an agent writing through its own tools. Every word is made up.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { box, hold } from './app-notes'
import { fresh, restart, saving, tabOf, together, type Together } from './two-people'

const SEEDS = `seed-count-${Date.now().toString(36)}`
const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS

test.beforeAll(() => {
  const folder = path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'apps', SEEDS)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'app.tsx'), `import { React, useAppPath } from '@hundredfold/app'
export const meta = { name: 'Seed count', version: '0.1.0' }
export const Page = () => React.createElement('div', { style: { padding: 12 } },
  React.createElement('p', null, 'At ' + useAppPath()), React.createElement('input', { 'aria-label': 'Packets' }))
export default Page
`)
  restart(true)
})
test.afterAll(() => restart(false))

/** An app starts turned off. */
async function turnOn(page: Page): Promise<void> {
  const status = await page.evaluate(async (id) => (await fetch(`/api/apps/${id}/enabled`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status, SEEDS)
  expect(status).toBe(200)
}

const blockIn = (page: Page) => tabOf(page).locator('note-app, note-app-on-canvas').filter({ has: page.locator('.note-app-room') })
const insideOf = (page: Page) => blockIn(page).locator('iframe[data-app-frame]').contentFrame().locator('iframe').contentFrame()
const packets = (page: Page) => insideOf(page).getByLabel('Packets')
const inRail = (page: Page) => {
  const rail = page.getByRole('navigation')
  return rail.getByRole('button', { name: 'Seed count' }).or(rail.getByRole('link', { name: 'Seed count' })).first()
}

/** What the page has on it, line by line, with the app where it stands. */
const linesOf = (page: Page) => tabOf(page).locator('affine-page-root').evaluate((root) =>
  [...root.querySelectorAll('affine-paragraph, affine-list, note-app')].map((one) => (one.localName === 'note-app' ? 'the app' : one.querySelector('v-line')?.textContent ?? '')))

const sizeOf = async (place: Locator) => { const { width, height } = await box(place); return [Math.round(width), Math.round(height)] }

async function typeIn(page: Page, browserName: string, words: string): Promise<void> {
  await packets(page).click()
  await page.waitForTimeout(300)
  // Firefox gives the app the keyboard and, on any page, its field only at the next press.
  if (browserName === 'firefox') await packets(page).click()
  await page.keyboard.type(words)
  await expect(packets(page)).toHaveValue(words)
}

const undo = (page: Page) => page.keyboard.press('ControlOrMeta+z')

const problems = ({ errors }: Together) => errors.filter((error) => !error.includes('sandboxed') && !/^\S*\/api\/\S+ due to access control checks\.$/.test(error))

const LINES = ['Beans by the south wall.', 'Dig the trench.', 'Ask about the water butt.']
const AFTER_FIRST = [LINES[0], 'the app', LINES[1], LINES[2]]

test('an app is put on a page, used, moved and resized with both looking on, and each step is taken back', async ({ browser, browserName }) => {
  test.setTimeout(240_000)
  const both = await together(browser, 'Allotment', LINES)
  const { first, second } = both
  await turnOn(first)
  await expect(inRail(first)).toBeVisible({ timeout: 20_000 })
  const line = await box(tabOf(first).getByText(LINES[0]!))
  await hold(first, inRail(first), { x: line.x + 60, y: line.y + line.height - 2 })
  await first.mouse.up()
  for (const page of [first, second]) {
    await expect.poll(() => linesOf(page)).toEqual(AFTER_FIRST)
    await expect(packets(page)).toBeVisible({ timeout: 20_000 })
  }

  // Each has their own of it, and what is typed in it is not the note's.
  await typeIn(second, browserName, '12')
  for (const key of ['Enter', 'Control+b', 'Backspace', 'Control+a']) await second.keyboard.press(key)
  await expect(packets(first)).toHaveValue('')
  for (const page of [first, second]) expect(await linesOf(page)).toEqual(AFTER_FIRST)
  await second.keyboard.press('Escape')
  await expect(blockIn(second).locator('.note-app-room')).not.toHaveAttribute('data-in-use', '')

  const place = (page: Page) => blockIn(page).locator('.note-app-place')
  const [width, height] = await sizeOf(place(first))
  const edge = await box(place(first))
  await first.mouse.move(edge.x + edge.width, edge.y + edge.height)
  await first.mouse.down()
  await first.mouse.move(edge.x + edge.width - 200, edge.y + edge.height + 60, { steps: 8 })
  await first.mouse.up()
  for (const page of [first, second]) await expect.poll(() => sizeOf(place(page))).toEqual([width! - 200, height! + 60])
  await first.waitForTimeout(700)

  // By the editor's own handle to below the last line.
  const now = await box(place(first))
  await first.mouse.move(now.x + 40, now.y + 12)
  const grip = await box(tabOf(first).locator('.affine-drag-handle-grabber').first())
  const last = await box(tabOf(first).getByText(LINES[2]!))
  await first.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 4 })
  await first.mouse.down()
  await first.mouse.move(last.x + 40, last.y, { steps: 10 })
  await first.mouse.move(last.x + 60, last.y + last.height - 2, { steps: 6 })
  await first.waitForTimeout(200)
  await first.mouse.up()
  for (const page of [first, second]) {
    await expect.poll(() => linesOf(page)).toEqual([...LINES, 'the app'])
    await expect(packets(page)).toBeVisible()
    expect(await sizeOf(place(page))).toEqual([width! - 200, height! + 60])
  }
  if (SHOTS) for (const [page, who] of [[first, 'owner'], [second, 'invited']] as const) await page.screenshot({ path: `${SHOTS}/app-whole-${who}.png` })

  await undo(first)
  for (const page of [first, second]) await expect.poll(() => linesOf(page)).toEqual(AFTER_FIRST)
  expect(await sizeOf(place(first))).toEqual([width! - 200, height! + 60])
  await undo(first)
  for (const page of [first, second]) await expect.poll(() => sizeOf(place(page))).toEqual([width, height])
  await undo(first)
  for (const page of [first, second]) await expect.poll(() => linesOf(page)).toEqual(LINES)
  expect(problems(both)).toEqual([])
  await both.done()
})

test('an app is put on a canvas, used, moved and resized with both looking on, and each step is taken back', async ({ browser, browserName }) => {
  test.setTimeout(240_000)
  const both = await together(browser, 'Plot map', LINES)
  const { first, second } = both
  await turnOn(first)
  for (const page of [first, second]) {
    await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
    await expect(tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible()
  }
  await expect(inRail(first)).toBeVisible({ timeout: 20_000 })
  const room = await box(tabOf(first).locator('[data-note-body]'))
  await hold(first, inRail(first), { x: room.x + room.width * 0.6, y: room.y + 140 })
  await first.mouse.up()
  for (const page of [first, second]) {
    await expect(blockIn(page)).toHaveCount(1)
    await tabOf(page).getByRole('button', { name: 'Fit everything' }).click()
    await expect(packets(page)).toBeVisible({ timeout: 20_000 })
  }
  await first.waitForTimeout(400)
  /** Where it stands on the canvas, whatever this browser's view of that. */
  const at = (page: Page) => blockIn(page).evaluate((block) => (block as unknown as { model: { xywh: string } }).model.xywh).then((xywh) => (JSON.parse(xywh) as number[]).map(Math.round))
  const start = await at(first)

  const middle = async (page: Page) => { const { x, y, width, height } = await box(blockIn(page)); return [x + width / 2, y + height / 2] as const }
  await second.mouse.click(...await middle(second))
  await second.waitForTimeout(350)
  await second.mouse.click(...await middle(second))
  await expect(blockIn(second).locator('.note-app-room')).toHaveAttribute('data-in-use', '')
  await typeIn(second, browserName, '12')
  await expect(packets(first)).toHaveValue('')
  await second.keyboard.press('Escape')
  await expect(blockIn(second).locator('.note-app-room')).not.toHaveAttribute('data-in-use', '')
  expect(await at(first)).toEqual(start)

  const move = async (from: readonly [number, number], by: readonly [number, number]) => {
    await first.mouse.move(...from)
    await first.mouse.down()
    await first.mouse.move(from[0] + by[0] / 2, from[1] + by[1] / 2, { steps: 4 })
    await first.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 4 })
    await first.mouse.up()
    await first.waitForTimeout(700)
  }
  await move(await middle(first), [-90, 40])
  const moved = await at(first)
  expect(moved[0]).toBeLessThan(start[0]!)
  expect(moved.slice(2)).toEqual(start.slice(2))
  await expect.poll(() => at(second)).toEqual(moved)
  const corner = await box(blockIn(first))
  await move([corner.x + corner.width, corner.y + corner.height], [70, 50])
  const resized = await at(first)
  expect(resized[2]).toBeGreaterThan(moved[2]!)
  await expect.poll(() => at(second)).toEqual(resized)
  await expect(packets(second)).toHaveValue('12')
  if (SHOTS) await second.screenshot({ path: `${SHOTS}/app-whole-canvas.png` })

  for (const was of [moved, start]) {
    await undo(first)
    for (const page of [first, second]) await expect.poll(() => at(page)).toEqual(was)
  }
  await undo(first)
  for (const page of [first, second]) await expect(blockIn(page)).toHaveCount(0)
  expect(problems(both)).toEqual([])
  await both.done()
})

test('an agent puts an app in a note below its first page: each reader starts it once, until somebody changes where it opens', async ({ browser }) => {
  test.setTimeout(240_000)
  const both = await together(browser, 'Seed order', LINES)
  const { first, second, agent, note } = both
  await turnOn(first)
  const save = async (change: (body: string) => string) => {
    const read = await agent.call('read_note', { path: note })
    expect(read.refused, read.text).toBe(false)
    const { revision, body } = JSON.parse(read.text).note as { revision: string; body: string }
    const saved = await agent.call('update_note', { path: note, expectedRevision: revision, body: change(body) })
    expect(saved.refused, saved.text).toBe(false)
  }
  const written = (at: string) => `\`\`\`app\n${SEEDS}${at}\n\`\`\``
  await save((body) => body.replace(LINES[1]!, `${written('/autumn')}\n\n${LINES[1]}`))
  const start = (page: Page) => blockIn(page).getByRole('button', { name: 'Start' })
  for (const page of [first, second]) {
    await expect.poll(() => linesOf(page)).toEqual(AFTER_FIRST)
    await expect(blockIn(page).getByText('Opens at /autumn')).toBeVisible()
    await expect(start(page)).toBeVisible()
  }
  await start(second).click()
  await expect(insideOf(second).getByText('At /autumn')).toBeVisible({ timeout: 20_000 })
  await expect(start(first)).toBeVisible()
  await second.reload({ waitUntil: 'networkidle' })
  await expect(insideOf(second).getByText('At /autumn')).toBeVisible({ timeout: 20_000 })
  await first.reload({ waitUntil: 'networkidle' })
  await expect(start(first)).toBeVisible()

  // The lines in another order: the app has moved, as large as somebody made it.
  const place = (page: Page) => blockIn(page).locator('.note-app-place')
  const edge = await box(place(second))
  await second.mouse.move(edge.x + edge.width, edge.y + edge.height)
  await second.mouse.down()
  await second.mouse.move(edge.x + edge.width - 220, edge.y + edge.height - 40, { steps: 8 })
  await second.mouse.up()
  const size = [Math.round(edge.width) - 220, Math.round(edge.height) - 40]
  for (const page of [first, second]) await expect.poll(() => sizeOf(place(page))).toEqual(size)
  await expect(saving(second)).toHaveText('Saved')
  await save((body) => `${body.replace(`${written('/autumn')}\n`, '').trim()}\n\n${written('/autumn')}\n`)
  for (const page of [first, second]) {
    await expect.poll(() => linesOf(page)).toEqual([...LINES, 'the app'])
    expect(await sizeOf(place(page))).toEqual(size)
  }
  await expect(insideOf(second).getByText('At /autumn')).toBeVisible({ timeout: 20_000 })

  await save((body) => body.replace('/autumn', '/spring'))
  for (const page of [first, second]) {
    await expect(blockIn(page).getByText('Opens at /spring')).toBeVisible()
    await expect(start(page)).toBeVisible()
  }
  await save((body) => body.replace(written('/spring'), ''))
  for (const page of [first, second]) await expect(blockIn(page)).toHaveCount(0)
  expect(problems(both)).toEqual([])
  await both.done()
})

/** How long a note took to be ready to type in, from when its page was asked for. */
async function opening(page: Page, address: string): Promise<number> {
  await page.goto('about:blank')
  await page.goto(address, { waitUntil: 'commit' })
  return page.evaluate(() => new Promise<number>((done) => {
    const look = () => (document.querySelector('[data-note-tab][data-note-ready="true"]') ? done(performance.now()) : requestAnimationFrame(look))
    look()
  }))
}

const median = (all: number[]) => { const sorted = [...all].sort((a, b) => a - b); return (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.ceil((sorted.length - 1) / 2)]!) / 2 }

// Measured, not part of the journeys: it means something only on a quiet machine. Alone, from the repository's root:
//   HUNDREDFOLD_VERIFY_MEASURE=1 scripts/verify-notes-page.sh app-whole.spec.ts -g SC-013
test('SC-013: a note with twelve apps is ready to type in as soon as the same note without them', async ({ browser }) => {
  test.skip(!process.env.HUNDREDFOLD_VERIFY_MEASURE, 'Set HUNDREDFOLD_VERIFY_MEASURE=1, on a quiet machine.')
  test.setTimeout(600_000)
  const words = Array.from({ length: 12 }, (_, index) => `Row ${index + 1} of the plot.`)
  const both = await together(browser, 'Twelve rows', ['Without apps.'])
  const { first, second, agent, note } = both
  await turnOn(first)
  const fill = async (path: string, body: string) => {
    const read = await agent.call('read_note', { path })
    const saved = await agent.call('update_note', { path, expectedRevision: JSON.parse(read.text).note.revision, body })
    expect(saved.refused, saved.text).toBe(false)
  }
  await fill(note, words.join('\n\n'))
  const without = new URL(first.url()).pathname
  await fill(await fresh(first, second, 'Twelve rows, twelve apps', ['With apps.']), words.map((line) => `${line}\n\n\`\`\`app\n${SEEDS}\n\`\`\``).join('\n\n'))
  const withApps = new URL(first.url()).pathname
  await expect(tabOf(first).locator('note-app')).toHaveCount(12)
  await second.goto('about:blank')
  const took = { without: [] as number[], with: [] as number[] }
  // In turn, and one of each first that does not count: what the browser keeps is there for both.
  for (let round = -1; round < 10; round += 1) {
    for (const which of round % 2 ? ['without', 'with'] as const : ['with', 'without'] as const) {
      const ms = await opening(first, which === 'with' ? withApps : without)
      if (round >= 0) took[which].push(ms)
      if (which === 'with') await expect(tabOf(first).locator('iframe[data-app-frame]').first()).toBeVisible()
      await first.waitForTimeout(500)
    }
  }
  const [bare, full] = [median(took.without), median(took.with)]
  const said = `SC-013: ready in ${Math.round(bare)} ms without apps and ${Math.round(full)} ms with twelve, medians of ten. Without: ${took.without.map(Math.round).join(' ')}. With: ${took.with.map(Math.round).join(' ')}. Load average ${os.loadavg().map((one) => one.toFixed(1)).join(' ')} on ${os.cpus().length} processors.`
  console.log(said)
  test.info().annotations.push({ type: 'SC-013', description: said })
  expect(full, said).toBeLessThanOrEqual(bare * 1.1)
  await both.done()
})
