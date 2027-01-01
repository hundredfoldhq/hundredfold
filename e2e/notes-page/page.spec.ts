/** A person's note in its tab, over a stand-in for the gateway's half of it. */
import { expect, test } from '@playwright/test'
import { gatewayToken } from '../chat-grid-drop/chat-grid-drop.helpers'
import { PHONE } from '../notes-tabs/notes-app'
import { ID, open, standIn } from './notes-page'

test('shows the words, then the editor, and saves what is typed', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })

  const note = page.locator(`[data-note-tab="${ID}"]`)
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  await expect(note.getByRole('textbox', { name: 'Title' })).toHaveValue('Garden plan')
  await expect(note.locator('[data-note-saving]')).toHaveText('Saved')
  await page.screenshot({ path: '/tmp/lon8198/page.png' })

  await note.getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Soon.')
  await expect(note.locator('[data-note-saving]')).toHaveText('Saved')
  expect(JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())).toContain('Soon.')
  expect(errors).toEqual([])
  await context.close()
})

test('keeps the words where they are when the editor takes their place', async ({ browser }) => {
  const { context, page } = await open(browser)
  await standIn(page)
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  await page.route(/assets\/mount-.*\.js/, async (route) => { await held; await route.continue() })
  await page.goto(`/notes/people/${ID}`)
  const note = page.locator(`[data-note-tab="${ID}"]`)
  const lines = ['Beans go by the south wall.', 'Order seed potatoes', 'Mend the cold frame', 'Later', 'Ask about the water butt.']
  const where = async () => {
    const boxes = [await note.getByRole('textbox', { name: 'Title' }).boundingBox()]
    for (const line of lines) boxes.push(await note.getByText(line, { exact: true }).boundingBox())
    return boxes.map((box) => box!)
  }
  await expect(note.locator('[data-note-words]').getByText(lines[0]!)).toBeVisible()
  const before = await where()
  release()
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  for (const [index, box] of (await where()).entries()) {
    expect(Math.abs(box.x - before[index]!.x)).toBeLessThanOrEqual(4)
    expect(Math.abs(box.y - before[index]!.y)).toBeLessThanOrEqual(4)
  }
  await context.close()
})

test('nothing of a note is left in the browser\'s storage', async ({ browser }) => {
  const { context, page } = await open(browser)
  await standIn(page, { title: 'Quince ledger', markdown: 'Pomegranate margins.' })
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(page.locator(`[data-note-tab="${ID}"]`)).toHaveAttribute('data-note-ready', 'true')
  await page.getByText('Pomegranate margins.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Medlar footnote.')
  await expect(page.locator('[data-note-saving]')).toHaveText('Saved')
  const kept = await page.evaluate(async () => {
    const out: string[] = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), document.cookie]
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((done) => { const ask = indexedDB.open(name!); ask.onsuccess = () => done(ask.result) })
      for (const store of db.objectStoreNames) {
        const all = await new Promise((done) => { const ask = db.transaction(store).objectStore(store).getAll(); ask.onsuccess = () => done(ask.result) })
        out.push(JSON.stringify(all))
      }
      db.close()
    }
    for (const key of await caches.keys()) {
      const cache = await caches.open(key)
      for (const request of await cache.keys()) out.push(request.url, await (await cache.match(request))!.text())
    }
    return out.join('\n')
  })
  for (const words of ['Quince ledger', 'Pomegranate', 'Medlar']) expect(kept).not.toContain(words)
  await context.close()
})

test('the title is the note\'s own, typed and undone like its words', async ({ browser }) => {
  const { context, page } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(page.locator(`[data-note-tab="${ID}"]`)).toHaveAttribute('data-note-ready', 'true')
  const title = page.getByRole('textbox', { name: 'Title' })
  const stored = () => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())
  await title.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' for spring')
  await expect.poll(stored).toContain('Garden plan for spring')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(title).not.toHaveValue('Garden plan for spring')
  await context.close()
})

test('a phone has Undo and Redo as buttons', async ({ browser, browserName }) => {
  test.skip(browserName === 'firefox', 'Firefox emulates no phone')
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, serviceWorkers: 'block', extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` } })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  const note = page.locator(`[data-note-tab="${ID}"]`)
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  await note.getByText('Ask about the water butt.').tap()
  await page.keyboard.press('End')
  await page.keyboard.type(' Soon.')
  await note.getByRole('button', { name: 'Undo' }).tap()
  await expect(note.getByText('Soon.', { exact: false })).toHaveCount(0)
  await note.getByRole('button', { name: 'Redo' }).tap()
  if (process.env.HUNDREDFOLD_VERIFY_SHOTS) await page.screenshot({ path: `${process.env.HUNDREDFOLD_VERIFY_SHOTS}/phone-undo-dark-390.png` })
  await expect(note.getByText('Soon.', { exact: false })).toBeVisible()
  await context.close()
})

// An ordinary note, and a very long one.
for (const [blocks, within] of [[100, 1500], [1000, 5000]] as const) {
  test(`a note of ${blocks} blocks has words within a second and the editor within ${within} ms`, async ({ browser, browserName }) => {
    test.skip(browserName !== 'chromium', 'the targets are set and measured in Chromium')
    const { context, page } = await open(browser)
    const markdown = Array.from({ length: blocks }, (_, i) => `Row ${i + 1} of the planting list, sown and watered.`).join('\n\n')
    await standIn(page, { markdown })
    // The stand-in's socket is there from the next load on.
    await page.reload({ waitUntil: 'networkidle' })
    const note = page.locator(`[data-note-tab="${ID}"]`)
    // Opened from inside the app, as a person opens one.
    const from = Date.now()
    await page.evaluate((to) => { history.pushState({}, '', to); dispatchEvent(new PopStateEvent('popstate')) }, `/notes/people/${ID}`)
    await expect(note.getByText('Row 1 of', { exact: false }).first()).toBeVisible()
    const words = Date.now() - from
    await expect(note).toHaveAttribute('data-note-ready', 'true')
    const ready = Date.now() - from
    console.log(`${blocks} blocks: words ${words} ms, editor ${ready} ms`)
    expect(words).toBeLessThan(1000)
    expect(ready).toBeLessThan(within)
    await context.close()
  })
}

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

test('a picture from the internet is asked for only when it is clicked', async ({ browser }) => {
  const { context, page } = await open(browser)
  const asked: string[] = []
  await context.route('https://pictures.example.com/**', (route) => {
    asked.push(route.request().url())
    return route.fulfill({ body: PIXEL, contentType: 'image/png' })
  })
  await standIn(page, { markdown: 'A seedling.\n\n![Seedling](https://pictures.example.com/seedling.png)\n\nWatered.' })
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(page.locator(`[data-note-tab="${ID}"]`)).toHaveAttribute('data-note-ready', 'true')
  await page.waitForTimeout(1000)
  expect(asked).toEqual([])
  await page.locator('affine-image').click()
  await expect(page.getByRole('dialog').locator('img')).toBeVisible()
  // The viewer may ask more than once; what matters is that nothing did before the click.
  expect(asked.length).toBeGreaterThan(0)
  await context.close()
})

test('words not yet saved are still there after looking at something else, and the page warns before it is left', async ({ browser }) => {
  const { context, page } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  const note = page.locator(`[data-note-tab="${ID}"]`)
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  const warned = () => page.evaluate(() => {
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    return leaving.defaultPrevented
  })
  await expect(page.locator('[data-note-saving]')).toHaveText('Saved')
  expect(await warned()).toBe(false)
  gateway.cut()
  await note.getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Kept for later.')
  expect(await warned()).toBe(true)
  const go = (to: string) => page.evaluate((to) => { history.pushState({}, '', to); dispatchEvent(new PopStateEvent('popstate')) }, to)
  await go('/todos')
  await expect(note).toHaveCount(0)
  expect(await warned()).toBe(true)
  gateway.up = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())).toContain('Kept for later.')
  await expect.poll(warned).toBe(false)
  await context.close()
})
