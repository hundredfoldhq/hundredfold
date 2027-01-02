/** A custom app in a note, on the page: whose the keys are, moving and resizing it, and what is pasted and copied. */
import { expect, test, type Browser, type Page } from '@playwright/test'
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from '../../packages/web/node_modules/lz-string'
import { kept, order, places, putApp, serveApps, setProp, takeOut } from './app-notes'
import { ID, open, standIn, type Sample } from './notes-page'

async function noteWithApp(browser: Browser, { props = {}, drawn = true, source, ...sample }: Partial<Sample> & { props?: Record<string, unknown>; drawn?: boolean; source?: string } = {}) {
  const { context, page } = await open(browser)
  // What the editor puts on the clipboard, which no engine lets a test read in the same way.
  await page.addInitScript(() => {
    const copied: Record<string, string> = {}
    Object.assign(window, { copied })
    const write = async (items: ClipboardItem[]) => {
      for (const item of items) for (const type of item.types) copied[type] = await (await item.getType(type)).text()
    }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write, writeText: async (text: string) => void (copied['text/plain'] = text) } })
  })
  await serveApps(page, undefined, source)
  const gateway = await standIn(page, sample)
  const id = putApp(gateway, props)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  const note = page.locator(`[data-note-tab="${ID}"]`)
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  const block = note.locator(`note-app[data-block-id="${id}"]`)
  const frames = note.locator('iframe[data-app-frame]')
  const app = frames.first().contentFrame().locator('iframe').contentFrame()
  const field = app.getByLabel('Field')
  if (drawn) await expect(field).toBeVisible()
  const doc = () => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())
  return { context, page, gateway, id, note, block, frames, app, field, doc }
}

/** An app that uses Tab and Escape itself, and lets nobody else have them. */
const KEEPS_KEYS = `import { React } from '@hundredfold/app'
export const Page = () => {
  const field = React.useRef(null)
  React.useEffect(() => {
    const keep = (event) => {
      if (event.key !== 'Tab' && event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.type === 'keydown') field.current.value += event.key === 'Tab' ? '>' : '!'
    }
    for (const type of ['keydown', 'keyup']) window.addEventListener(type, keep, true)
    window.addEventListener('focus', () => field.current.focus())
  }, [])
  return React.createElement('input', { ref: field, 'aria-label': 'Field' })
}
export default Page`

const box = async (at: ReturnType<Page['locator']>) => (await at.boundingBox())!

/** Takes hold of an edge and moves it by so much. */
async function drag(page: Page, from: { x: number; y: number }, by: { x: number; y: number }, letGo = true) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + by.x / 2, from.y + by.y / 2, { steps: 4 })
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 4 })
  if (letGo) await page.mouse.up()
}

test('what is typed in an app changes nothing in the note, and the other way round', async ({ browser }) => {
  const { context, page, note, field, doc } = await noteWithApp(browser)
  await note.getByText('Ask about the water butt.').dblclick()
  await field.click()
  const before = doc()
  await page.keyboard.type('xyz')
  for (const key of ['Control+b', 'Enter', 'Tab', 'Control+z', 'Control+a', 'Delete', 'Backspace']) await page.keyboard.press(key)
  await page.waitForTimeout(300)
  expect(doc()).toBe(before)
  await field.fill('xy')
  await note.getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Soon.')
  await expect.poll(doc).toContain('Ask about the water butt. Soon.')
  await expect(field).toHaveValue('xy')
  await context.close()
})

test('one press in an app gives it the keyboard, whatever was being done in the note', async ({ browser, browserName }) => {
  const { context, page, note, block, frames, field } = await noteWithApp(browser)
  const words = note.getByText('Ask about the water butt.')
  const before = {
    'writing': async () => { await words.click(); await page.keyboard.press('End'); await page.keyboard.type('.') },
    'words selected': () => words.dblclick(),
    'the app selected': async () => { await field.click(); await page.keyboard.press('Escape'); await expect(block.locator('.note-app-room')).not.toHaveAttribute('data-in-use', '') },
    'the title': () => note.getByRole('textbox', { name: 'Title' }).click(),
  }
  let typed = ''
  for (const [what, act] of Object.entries(before)) {
    await act()
    await page.waitForTimeout(150)
    await field.click()
    await page.waitForTimeout(300)
    expect(await frames.first().evaluate((frame) => document.activeElement === frame), what).toBe(true)
    // Firefox gives the app the keyboard and, on any page, its field only at the next press.
    if (browserName === 'firefox') await field.click()
    await page.keyboard.type('x')
    typed += 'x'
    await expect(field, what).toHaveValue(typed)
  }
  await context.close()
})

test('Escape comes out with the block selected, Enter goes back to where the focus was, and the note has its keys', async ({ browser }) => {
  const { context, page, gateway, block, field, id } = await noteWithApp(browser)
  await field.click()
  await page.keyboard.type('a')
  await expect(block.locator('.note-app-room')).toHaveAttribute('data-in-use', '')
  await page.keyboard.press('Escape')
  await expect(block.locator('.note-app-room')).not.toHaveAttribute('data-in-use', '')
  await page.keyboard.press('Enter')
  await expect(block.locator('.note-app-room')).toHaveAttribute('data-in-use', '')
  await page.waitForTimeout(100)
  await page.keyboard.type('b')
  await expect(field).toHaveValue('ab')
  await page.keyboard.press('Escape')
  await expect(block.locator('.note-app-room')).not.toHaveAttribute('data-in-use', '')
  await page.keyboard.press('Backspace')
  await expect(block).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(field).toBeVisible()
  await expect.poll(() => kept(gateway, id)).toMatchObject({ 'prop:app': 'seed-box' })
  await context.close()
})

test('with the keyboard alone somebody goes into an app that keeps Tab and Escape, uses it, comes out and types in the note', async ({ browser }) => {
  const { context, page, note, block, field, doc } = await noteWithApp(browser, { source: KEEPS_KEYS })
  const title = note.getByRole('textbox', { name: 'Title' })
  for (let presses = 0; presses < 60 && !(await title.evaluate((element) => element === document.activeElement)); presses += 1) await page.keyboard.press('Tab')
  await expect(title).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.type('First. ')
  await expect.poll(doc).toContain('First. ')
  const room = block.locator('.note-app-room')
  const selected = block.locator('.selected-style')
  for (let presses = 0; presses < 4 && !(await selected.isVisible()); presses += 1) {
    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(250)
  }
  await expect(selected).toBeVisible()
  expect(await selected.evaluate((element) => getComputedStyle(element).boxShadow)).toContain('0px 0px 0px 1px')
  await page.keyboard.press('Enter')
  await expect(room).toHaveAttribute('data-in-use', '')
  await expect(selected).toHaveCount(0)
  await page.waitForTimeout(150)
  const before = doc()
  await page.keyboard.type('a')
  await page.keyboard.press('Tab')
  await page.keyboard.type('b')
  await expect(field).toHaveValue('a>b')
  await page.keyboard.press('Escape')
  await expect(field).toHaveValue('a>b!')
  await expect(room).toHaveAttribute('data-in-use', '')
  await page.keyboard.press('Escape')
  await expect(room).not.toHaveAttribute('data-in-use', '')
  await expect(selected).toBeVisible()
  expect(doc()).toBe(before)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('Then. ')
  await expect.poll(doc).toContain('Then. ')
  await context.close()
})

test('a Tab past an app, with nothing focused, changes nothing in the note, and a press gives the note its keys again', async ({ browser }) => {
  const { context, page, note, app, field, doc } = await noteWithApp(browser)
  await note.getByText('Mend the cold frame').click()
  await field.click()
  await app.getByText('Later').focus()
  const before = doc()
  await page.keyboard.press('Tab')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  for (const key of ['Tab', 'Backspace', 'x', 'Control+b']) await page.keyboard.press(key)
  await page.waitForTimeout(300)
  expect(doc()).toBe(before)
  await note.getByText('Mend the cold frame').click()
  await page.keyboard.press('End')
  const at = (await box(note.getByText('Mend the cold frame'))).x
  await page.keyboard.press('Tab')
  await expect.poll(async () => (await box(note.getByText('Mend the cold frame'))).x).toBeGreaterThan(at + 8)
  await context.close()
})

test('the note has its keys when the app in use is taken out of it, or turned off', async ({ browser }) => {
  for (const how of ['taken out', 'turned off']) {
    const { context, page, gateway, note, block, field, id, doc } = await noteWithApp(browser)
    await field.click()
    await page.keyboard.type('a')
    if (how === 'taken out') {
      takeOut(gateway, id)
      await expect(block).toHaveCount(0)
    } else {
      await serveApps(page, [{ id: 'seed-box', enabled: false }])
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.evaluate(() => document.querySelector('iframe[data-app-frame]')?.remove())
    }
    await note.getByText('Order seed potatoes').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' today')
    await expect.poll(doc).toContain('Order seed potatoes today')
    await context.close()
  }
})

test('somebody else’s change to an app ends its use, and what is typed then goes nowhere', async ({ browser }) => {
  const { context, page, gateway, block, app, field, id, doc } = await noteWithApp(browser)
  await field.click()
  await page.keyboard.type('a')
  setProp(gateway, id, 'height', 340)
  await expect(block.locator('.note-app-room')).not.toHaveAttribute('data-in-use', '')
  const before = doc()
  await page.keyboard.type('bc')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  expect(doc()).toBe(before)
  await expect(block).toHaveCount(1)
  await expect(field).toHaveValue('a')
  // Firefox gives a field that had the focus before no focus at the first press back in its frame, on any page.
  await app.getByText('At /').click()
  await field.click()
  await page.keyboard.type('d')
  await expect(field).toHaveValue('ad')
  await context.close()
})

test('what is typed once an app is no longer in use is no shortcut of the dashboard’s', async ({ browser }) => {
  for (const how of ['left', 'changed', 'taken out']) {
    const { context, page, gateway, note, block, field, id, doc } = await noteWithApp(browser)
    await field.click()
    await page.keyboard.type('a')
    await expect(block.locator('.note-app-room')).toHaveAttribute('data-in-use', '')
    if (how === 'left') await page.keyboard.press('Escape')
    else if (how === 'changed') setProp(gateway, id, 'height', 340)
    else takeOut(gateway, id)
    await expect(note.locator('.note-app-room[data-in-use]')).toHaveCount(0)
    const seen = async () => [doc(), page.url(), (await box(note)).width, await page.getByRole('dialog').count()]
    const before = await seen()
    await page.keyboard.type('mincsjk?/[]')
    await page.waitForTimeout(400)
    expect(await seen(), how).toEqual(before)
    await context.close()
  }
})

test('what is typed with a block selected is no shortcut of the dashboard’s', async ({ browser }) => {
  const { context, page } = await open(browser)
  await standIn(page, { markdown: 'Above the line.\n\n---\n\nBelow the line.' })
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await page.locator('affine-divider').click()
  const before = page.url()
  await page.keyboard.type('nim')
  await page.waitForTimeout(400)
  expect(page.url()).toBe(before)
  // The keys the note has a use for are its own as before.
  await page.keyboard.press('Backspace')
  await expect(page.locator('affine-divider')).toHaveCount(0)
  await context.close()
})

test('an edge or the corner resizes it, sent as one change, and undone and done again as one', async ({ browser }) => {
  const { context, page, gateway, block, id } = await noteWithApp(browser)
  const size = () => [kept(gateway, id)!['prop:width'], kept(gateway, id)!['prop:height']]
  let changes = 0
  gateway.live.doc.on('update', () => { changes += 1 })
  const room = await box(block.locator('.note-app-place'))
  await drag(page, { x: room.x + room.width, y: room.y + room.height }, { x: -200, y: 60 }, false)
  expect(changes).toBe(0)
  await page.mouse.up()
  await expect.poll(size).toEqual([Math.round(room.width - 200), 360])
  expect(changes).toBe(1)
  const now = await box(block.locator('.note-app-place'))
  expect([Math.round(now.width), Math.round(now.height)]).toEqual(size())
  await block.locator('[data-note-app-bar]').click({ position: { x: 90, y: 10 } })
  await page.keyboard.press('Control+z')
  await expect.poll(size).toEqual([0, 300])
  await page.keyboard.press('Control+Shift+Z')
  await expect.poll(size).toEqual([Math.round(room.width - 200), 360])
  // Never smaller than its least, and as wide as the note once it is dragged to the edge of that.
  await expect.poll(async () => Math.round((await box(block.locator('.note-app-place'))).width)).toBe(Math.round(now.width))
  await drag(page, { x: now.x + now.width, y: now.y + now.height }, { x: -460, y: -300 })
  await expect.poll(size).toEqual([240, 160])
  await drag(page, { x: now.x + 240, y: now.y + 80 }, { x: 560, y: 0 })
  await expect.poll(size).toEqual([0, 160])
  await context.close()
})

test('a wheel over it scrolls the note, where the app has no more to scroll', async ({ browser }) => {
  const { context, page, block } = await noteWithApp(browser, { markdown: Array.from({ length: 60 }, (_, line) => `Line ${line + 1} of a long note.`).join('\n\n') })
  const at = await box(block.locator('.note-app-place'))
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
  await page.mouse.wheel(0, 100)
  await expect.poll(async () => (await box(block.locator('.note-app-place'))).y).toBeLessThan(at.y - 50)
  await context.close()
})

test('an edge that is pressed and not moved changes nothing', async ({ browser }) => {
  const { context, page, gateway, block } = await noteWithApp(browser)
  let changes = 0
  gateway.live.doc.on('update', () => { changes += 1 })
  const room = await box(block.locator('.note-app-place'))
  await page.mouse.click(room.x + room.width, room.y + 60)
  await page.mouse.click(room.x + 200, room.y + room.height)
  await page.waitForTimeout(300)
  expect(changes).toBe(0)
  await context.close()
})

test('a finger resizes it by its grips, and scrolls from everywhere else along its edges', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets a test move a finger')
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', hasTouch: true, isMobile: true })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  await serveApps(page)
  const gateway = await standIn(page, { markdown: Array.from({ length: 40 }, (_, line) => `Line ${line + 1} of a long note.`).join('\n\n') })
  const id = putApp(gateway, {}, 4)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  const place = page.locator('.note-app-place')
  await expect(page.locator('iframe[data-app-frame]')).toBeVisible()
  const cdp = await context.newCDPSession(page)
  const finger = async (from: { x: number; y: number }, by: { x: number; y: number }) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
    for (let part = 1; part <= 8; part += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (by.x * part) / 8, y: from.y + (by.y * part) / 8 }] })
      await page.waitForTimeout(20)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(300)
  }
  const size = () => [kept(gateway, id)!['prop:width'], kept(gateway, id)!['prop:height']]
  // Up the screen from the right edge, on its grip and off it, from the lower edge, from the corner, and from the app itself.
  for (const [across, down] of [[1, 0.5], [1, 0.25], [0.2, 1], [1, 1], [0.5, 0.6]] as const) {
    const at = await box(place)
    await finger({ x: at.x + at.width * across - 2 * across, y: at.y + at.height * down - 2 * down }, { x: 0, y: -90 })
    expect((await box(place)).y, `from ${across}, ${down}`).toBeLessThan(at.y - 40)
    expect(size()).toEqual([0, 300])
    await finger({ x: 20, y: 200 }, { x: 0, y: at.y - (await box(place)).y })
  }
  const at = await box(place)
  await finger({ x: at.x + at.width / 2, y: at.y + at.height }, { x: 0, y: 60 })
  await expect.poll(size).toEqual([0, 360])
  await finger({ x: at.x + at.width - 1, y: at.y + 180 }, { x: -60, y: 0 })
  await expect.poll(size).toEqual([Math.round(at.width - 60), 360])
  await context.close()
})

test('the editor’s handle moves it, with no second app running meanwhile, and that is one step to undo', async ({ browser }) => {
  const { context, page, gateway, note, block, frames, field } = await noteWithApp(browser)
  await expect(field).toBeVisible()
  const before = order(gateway)
  const at = await box(block.locator('.note-app-place'))
  await page.mouse.move(at.x + 40, at.y + 12)
  const grip = note.locator('.affine-drag-handle-grabber').first()
  await expect(grip).toBeVisible()
  const handle = await box(grip)
  const target = await box(note.getByText('Ask about the water butt.'))
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2, { steps: 4 })
  await page.mouse.down()
  await page.mouse.move(target.x + 40, target.y, { steps: 10 })
  await page.mouse.move(target.x + 60, target.y + target.height - 2, { steps: 6 })
  await page.waitForTimeout(200)
  expect(await page.locator('iframe[data-app-frame]').count()).toBe(1)
  await page.mouse.up()
  await expect.poll(() => order(gateway)).not.toEqual(before)
  expect([...order(gateway)].sort()).toEqual([...before].sort())
  await expect(frames).toHaveCount(1)
  await expect(field).toBeVisible()
  await note.getByText('Ask about the water butt.').click()
  await page.keyboard.press('Control+z')
  await expect.poll(() => order(gateway)).toEqual(before)
  await context.close()
})

test('Move up and Move down in its menu move it a block at a time, each one step to undo, and keep it selected', async ({ browser }) => {
  const { context, page, gateway, note, block, frames, field } = await noteWithApp(browser)
  const before = order(gateway)
  const at = before.indexOf('seed-box')
  const moved = (to: number) => { const rest = before.filter((one) => one !== 'seed-box'); rest.splice(to, 0, 'seed-box'); return rest }
  const choose = async (name: string) => {
    await block.getByRole('button', { name: 'More for Seed box' }).click()
    await page.getByRole('menuitem', { name }).click()
    await expect(page.getByRole('menu')).toHaveCount(0)
  }
  await choose('Move down')
  await expect.poll(() => order(gateway)).toEqual(moved(at + 1))
  await expect(field).toBeVisible()
  await expect(frames).toHaveCount(1)
  await choose('Move up')
  await expect.poll(() => order(gateway)).toEqual(before)
  await page.keyboard.press('Control+z')
  await expect.poll(() => order(gateway)).toEqual(moved(at + 1))
  await page.keyboard.press('Control+z')
  await expect.poll(() => order(gateway)).toEqual(before)
  for (let to = at - 1; to >= 0; to -= 1) {
    await choose('Move up')
    await expect.poll(() => order(gateway)).toEqual(moved(to))
  }
  await block.getByRole('button', { name: 'More for Seed box' }).click()
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await choose('Move down')
  await expect.poll(() => order(gateway)).toEqual(moved(1))
  // It is the selected block, so the note's keys are for it.
  await page.keyboard.press('Backspace')
  await expect(note.locator('note-app')).toHaveCount(0)
  await context.close()
})

test('a press in an app closes an open menu, and the note has no keys', async ({ browser }) => {
  const { context, page, block, app, field, doc } = await noteWithApp(browser)
  await block.getByRole('button', { name: 'More for Seed box' }).click()
  await expect(page.getByRole('menuitem', { name: 'Small' })).toBeVisible()
  const before = doc()
  await app.getByText('At /').click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await field.click()
  await page.keyboard.type('a')
  await page.keyboard.press('Control+b')
  await expect(field).toHaveValue('a')
  expect(doc()).toBe(before)
  await context.close()
})

test('what is chosen in its menu can be undone by the keyboard at once', async ({ browser }) => {
  const { context, page, gateway, block, field, id } = await noteWithApp(browser)
  const choose = async (name: string) => {
    await block.getByRole('button', { name: 'More for Seed box' }).click()
    await page.getByRole('menuitem', { name }).click()
    await expect(page.getByRole('menu')).toHaveCount(0)
  }
  const size = () => [kept(gateway, id)?.['prop:width'], kept(gateway, id)?.['prop:height']]
  await choose('Small')
  await expect.poll(size).toEqual([320, 240])
  await page.keyboard.press('Control+z')
  await expect.poll(size).toEqual([0, 300])
  await choose('Remove from the note')
  await expect(block).toHaveCount(0)
  await expect(page.getByRole('menu')).toHaveCount(0)
  // A letter is no shortcut of the dashboard's.
  await page.keyboard.press('n')
  await page.waitForTimeout(300)
  await expect(page).toHaveURL(new RegExp(ID))
  await page.keyboard.press('Control+z')
  await expect(field).toBeVisible()
  // Closed with nothing chosen, its button has the focus again.
  const more = block.getByRole('button', { name: 'More for Seed box' })
  await more.click()
  await page.keyboard.press('Escape')
  await expect(more).toBeFocused()
  await context.close()
})

test('Escape in the title, or in another field of the dashboard, stays there, and Backspace leaves the app in the note', async ({ browser }) => {
  const { context, page, gateway, note, block, field } = await noteWithApp(browser)
  const before = order(gateway)
  for (const other of [note.getByRole('textbox', { name: 'Title' }), page.getByPlaceholder('Search all notes')]) {
    await field.click()
    await expect(block.locator('.note-app-room')).toHaveAttribute('data-in-use', '')
    await other.click()
    await page.keyboard.type('xy')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    expect(await page.evaluate(() => document.activeElement?.closest('editor-host') === null)).toBe(true)
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(200)
    expect(order(gateway)).toEqual(before)
  }
  await expect(block).toHaveCount(1)
  await context.close()
})

test('an app that could not be read says so and why, and Start reads it again', async ({ browser }) => {
  const { context, page, block, field } = await noteWithApp(browser)
  let fails = true
  await page.route('**/api/apps/*/client*', (route) => (fails ? route.abort() : route.fallback()))
  await page.reload({ waitUntil: 'networkidle' })
  await expect(block.getByText('This app could not load.')).toBeVisible()
  await expect(block.locator('[data-note-app-box] span')).toHaveCount(2)
  fails = false
  await block.getByRole('button', { name: 'Start' }).click()
  await expect(field).toBeVisible()
  await context.close()
})

test('the corner pulled straight down in a narrow window keeps the width it has on a wider one', async ({ browser }) => {
  const { context, page, gateway, block, id, field } = await noteWithApp(browser, { props: { width: 640 } })
  await page.setViewportSize({ width: 600, height: 900 })
  await expect.poll(async () => (await block.locator('.note-app-place').boundingBox())?.width ?? Infinity).toBeLessThan(630)
  const at = await box(block.locator('[data-edge=corner]'))
  await drag(page, { x: at.x + at.width / 2, y: at.y + at.height / 2 }, { x: 0, y: 60 })
  await expect.poll(() => kept(gateway, id)?.['prop:height']).toBe(360)
  expect(kept(gateway, id)?.['prop:width']).toBe(640)
  await expect(field).toBeVisible()
  await context.close()
})

test('somebody who can only read the note uses the app, by the keyboard as well, and is offered no edge and no menu', async ({ browser }) => {
  const { context, page, block, field } = await noteWithApp(browser, { role: 'viewer' })
  await field.click()
  await page.keyboard.type('mi')
  await page.keyboard.press('Escape')
  await expect(block.locator('.note-app-room')).not.toHaveAttribute('data-in-use', '')
  await expect(block.locator('.selected-style')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(block.locator('.note-app-room')).toHaveAttribute('data-in-use', '')
  await page.waitForTimeout(100)
  await page.keyboard.type('ne')
  await expect(field).toHaveValue('mine')
  await expect(block.locator('.note-app-edge')).toHaveCount(0)
  await expect(block.getByRole('button', { name: /^More/ })).toHaveCount(0)
  await expect(block.getByRole('button', { name: 'Open Seed box in a tab' })).toBeVisible()
  await context.close()
})

test('a size outside the limits, or that is none, is drawn within them', async ({ browser }) => {
  for (const [props, width, height] of [[{ width: 10, height: 5 }, 240, 160], [{ width: 320, height: 9_999 }, 320, 2400], [{ width: 'wide', height: null }, null, 360]] as const) {
    const { context, block } = await noteWithApp(browser, { props, drawn: false })
    const drawn = await box(block.locator('.note-app-place'))
    expect(Math.round(drawn.height)).toBe(height)
    if (width) expect(Math.round(drawn.width)).toBe(width)
    else expect(drawn.width).toBeGreaterThan(600)
    await context.close()
  }
})

test('copied as text it is its Markdown, and a pasted one that is not plain is left out, with the rest there', async ({ browser }) => {
  const { context, page, gateway, note, block } = await noteWithApp(browser, { props: { path: '/freezer' }, drawn: false })
  await block.locator('[data-note-app-bar]').click({ position: { x: 90, y: 10 } })
  // Headless WebKit copies nothing from the keyboard where no words are selected, so the browser's event is given.
  await page.evaluate(() => document.activeElement!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true, composed: true })))
  const copied = () => page.evaluate(() => (window as unknown as { copied: Record<string, string> }).copied)
  await expect.poll(async () => (await copied())['text/plain']).toContain('```app\nseed-box/freezer\n```')
  await expect.poll(async () => (await copied())['text/html']).toContain('data-blocksuite-snapshot')
  const [, packed] = /data-blocksuite-snapshot='([^']+)'/.exec((await copied())['text/html']!)!
  const held = JSON.parse(decompressFromEncodedURIComponent(packed!)) as Record<string, string>
  const slice = JSON.parse(held['BLOCKSUITE/SNAPSHOT']!) as { snapshot: { content: [{ children: { id: string; props: Record<string, unknown> }[] }] } }
  const [card] = slice.snapshot.content
  const [one] = card.children
  let made = 0
  const withProps = (props: Record<string, unknown>) => ({ ...one!, id: `pasted${(made += 1)}`, props: { ...one!.props, ...props } })
  card.children = [withProps({ app: '../other' }), withProps({ path: '/a?b' }), withProps({ width: -4 }), withProps({ path: '/plain' })]
  const html = `<div data-blocksuite-snapshot='${compressToEncodedURIComponent(JSON.stringify({ ...held, 'BLOCKSUITE/SNAPSHOT': JSON.stringify(slice) }))}'><p></p></div>`
  await note.getByText('Ask about the water butt.').click()
  await page.evaluate((pasted) => {
    const data = new DataTransfer()
    data.setData('text/html', pasted)
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true })
    // Firefox gives an event made by a page none of what it was made with.
    Object.defineProperty(event, 'clipboardData', { value: data })
    document.activeElement!.dispatchEvent(event)
  }, html)
  await expect.poll(() => places(gateway)).toEqual(['/freezer', '/plain'])
  await context.close()
})
