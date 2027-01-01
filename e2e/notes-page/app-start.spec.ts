/** Which custom apps in a note run, where each waits for a press, and what its box says and shows. */
import { expect, test, type Browser, type Page } from '@playwright/test'
import { keepStarts, kept, places, putApp, serveApps, setProp, type Told } from './app-notes'
import { ID, open, standIn, type Sample } from './notes-page'

async function note(browser: Browser, { told = { starts: [] }, ...sample }: Partial<Sample> & { told?: Told } = {}) {
  const { context, page } = await open(browser)
  await serveApps(page)
  const gateway = await standIn(page, sample)
  await keepStarts(page, gateway, told)
  const tab = page.locator(`[data-note-tab="${ID}"]`)
  const app = (block: string) => tab.locator(`note-app[data-block-id="${block}"]`)
  const inside = (block: string) => app(block).locator('iframe[data-app-frame]').contentFrame().locator('iframe').contentFrame()
  const show = async () => {
    await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
    await expect(tab).toHaveAttribute('data-note-ready', 'true')
  }
  return { context, page, gateway, tab, app, inside, show, told }
}

const stored = (page: Page) => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))

test('below its first page an app waits for Start, and then starts by itself wherever its reader opens the note', async ({ browser }) => {
  const told: Told = { starts: [] }
  const first = await note(browser, { told })
  const block = putApp(first.gateway, { path: '/freezer' })
  const other = putApp(first.gateway, { path: '/cellar' }, 3)
  await first.show()
  await expect(first.app(block).getByText('Opens at /freezer')).toBeVisible()
  await expect(first.tab.locator('iframe[data-app-frame]')).toHaveCount(0)
  await first.app(block).getByRole('button', { name: 'Start' }).click()
  await expect(first.inside(block).getByText('At /freezer')).toBeVisible()
  await expect(first.app(other).getByText('Opens at /cellar')).toBeVisible()
  expect(told.starts).toEqual([{ app: 'seed-box', path: '/freezer' }])
  expect(await stored(first.page)).not.toContain('freezer')
  // Somebody changes where it opens, and it waits again.
  setProp(first.gateway, block, 'path', '/shed')
  await expect(first.app(block).getByText('Opens at /shed')).toBeVisible()
  await first.context.close()

  const second = await note(browser, { told })
  const again = putApp(second.gateway, { path: '/freezer' })
  await second.show()
  await expect(second.inside(again).getByText('At /freezer')).toBeVisible()
  expect(second.gateway.asked).not.toContain('PUT app-starts')
  await second.context.close()
})

test('a press the gateway could not keep starts the app, which goes on when it is moved', async ({ browser }) => {
  const { context, page, gateway, app, inside, show } = await note(browser, { told: { starts: [], fails: true } })
  const block = putApp(gateway, { path: '/freezer' })
  await show()
  await app(block).getByRole('button', { name: 'Start' }).click()
  await expect(inside(block).getByText('At /freezer')).toBeVisible()
  await app(block).getByRole('button', { name: 'More for Seed box' }).click()
  await page.getByRole('menuitem', { name: 'Move down' }).click()
  await expect(inside(block).getByText('At /freezer')).toBeVisible()
  expect(gateway.asked.filter((one) => one === 'PUT app-starts')).toHaveLength(1)
  await context.close()
})

test('Always open here counts as a press, and the app goes on running there', async ({ browser }) => {
  const { context, page, gateway, app, inside, show, told } = await note(browser)
  const block = putApp(gateway)
  await show()
  const more = app(block).getByRole('button', { name: 'More for Seed box' })
  await more.click()
  await expect(page.getByRole('menuitem', { name: 'Small' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Always open here' })).toHaveCount(0)
  // A press in the app closes the menu, and the app keeps the keyboard.
  await inside(block).getByText('At /').click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  // Firefox under test gives a field no focus at the first press in a frame after one outside it, on any page.
  await inside(block).getByLabel('Field').click()
  await page.keyboard.type('kept')
  await inside(block).getByText('Later').click()
  await expect(inside(block).getByText('At /later')).toBeVisible()
  await expect(inside(block).getByLabel('Field')).toHaveValue('kept')
  expect(places(gateway)).toEqual(['/'])
  await more.click()
  await page.getByRole('menuitem', { name: 'Always open here' }).click()
  await expect.poll(() => kept(gateway, block)!['prop:path']).toBe('/later')
  await expect.poll(() => told.starts).toEqual([{ app: 'seed-box', path: '/later' }])
  await expect(inside(block).getByText('At /later')).toBeVisible()
  await expect(inside(block).getByLabel('Field')).toHaveValue('kept')
  await context.close()
})

test('of twelve apps scrolled past no more than four run at once, and the one in use is never stopped', async ({ browser }) => {
  const { context, page, gateway, tab, app, inside, show } = await note(browser)
  const blocks = Array.from({ length: 12 }, (_, index) => putApp(gateway, { height: 200 }, index + 1))
  await show()
  const first = blocks[0]!
  await inside(first).getByLabel('Field').click()
  await page.keyboard.type('mine')
  const frames = tab.locator('iframe[data-app-frame]')
  const counts: number[] = []
  for (const block of blocks) {
    await app(block).evaluate((element) => element.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(150)
    counts.push(await frames.count())
  }
  expect(Math.max(...counts)).toBe(4)
  const last = blocks.at(-1)!
  await expect(inside(last).getByLabel('Field')).toBeVisible()
  await app(first).evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await expect(inside(first).getByLabel('Field')).toHaveValue('mine')
  await expect(app(first).locator('.note-app-room')).toHaveAttribute('data-in-use', '')
  await context.close()
})

test('its name shows at the smallest size, and while it is in use', async ({ browser }) => {
  const { context, gateway, app, inside, show } = await note(browser)
  const block = putApp(gateway, { width: 240, height: 160 })
  await show()
  const name = app(block).locator('[data-note-app-bar]').getByText('Seed box')
  const whole = () => name.evaluate((element) => element.scrollWidth <= element.clientWidth && element.clientWidth > 0)
  await expect(name).toBeVisible()
  expect(await whole()).toBe(true)
  await inside(block).getByLabel('Field').click()
  await expect(app(block).locator('.note-app-room')).toHaveAttribute('data-in-use', '')
  await expect(name).toBeInViewport({ ratio: 1 })
  expect(await whole()).toBe(true)
  await context.close()
})

test('somebody with no custom apps is not told which app it is', async ({ browser }) => {
  const { context, page, gateway, app, show } = await note(browser, { role: 'editor' })
  await page.route('**/api/apps', (route) => route.fulfill({ status: 403, json: { error: 'Not allowed' } }))
  const block = putApp(gateway)
  await show()
  await expect(app(block).getByText('You can’t use custom apps here.')).toBeVisible()
  expect(await app(block).locator('.note-app-place').textContent()).toBe('Custom appYou can’t use custom apps here.')
  await expect(app(block).getByRole('button', { name: /^Open/ })).toHaveCount(0)
  await context.close()
})

test('the first drawing has each app’s box at its size, and nothing moves when the editor takes over', async ({ browser }) => {
  const { context, page, gateway, tab } = await note(browser, {
    markdown: 'Beans go by the south wall.\n\n```app\nseed-box\n```\n\nIn between.\n\n```app\nseed-box/cellar\n```\n\nAsk about the water butt.',
    told: { starts: [], apps: [{ width: 0, height: 300 }, { width: 320, height: 240 }] },
  })
  const blocks = [...gateway.live.doc.getMap<never>('blocks').entries()] as [string, { get(key: string): unknown }][]
  const ids = blocks.filter(([, block]) => block.get('prop:app')).sort(([, a], [, b]) => String(a.get('prop:path')).length - String(b.get('prop:path')).length).map(([id]) => id)
  setProp(gateway, ids[0]!, 'height', 300)
  setProp(gateway, ids[1]!, 'width', 320)
  setProp(gateway, ids[1]!, 'height', 240)
  // The editor's own code is on its way until the first drawing has been measured.
  let arrive = () => {}
  const held = new Promise<void>((resolve) => { arrive = resolve })
  await page.route(/\/assets\/mount-[^/]*\.js$/, async (route) => { await held; await route.continue() })
  await page.goto(`/notes/people/${ID}`)
  const first = tab.locator('[data-note-app-first]')
  await expect(first).toHaveCount(2)
  await expect(first.first()).toContainText('Seed box')
  const spot = async (at: ReturnType<Page['locator']>) => { const { x, y, width, height } = (await at.boundingBox())!; return [x, y, width, height].map(Math.round) }
  // Each from the line before it, since the two drawings measure a line of words differently.
  const lines = async () => {
    const [first, ...rest] = await Promise.all(['Beans go by', 'In between.', 'Ask about'].map(async (words) => (await spot(tab.getByText(words)))[1]!))
    return rest.map((at) => at - first!)
  }
  const before = [await spot(first.nth(0)), await spot(first.nth(1))]
  const apart = await lines()
  arrive()
  await expect(tab).toHaveAttribute('data-note-ready', 'true')
  const drawn = tab.locator('.note-app-place')
  await expect(drawn).toHaveCount(2)
  expect([await spot(drawn.nth(0)), await spot(drawn.nth(1))]).toEqual(before)
  expect(await lines()).toEqual(apart)
  await context.close()
})
