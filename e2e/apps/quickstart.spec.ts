import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { DESKTOP, PHONE, agentContext, api, cli, configText, editApp, instanceHome, open, run, sandbox, shot, writeAppFile, writeConfig } from './gateway'

/**
 * The quickstart of specs/022-custom-apps (steps 2 to 17) and the spec's measured success criteria, against the example
 * app. Run it with `e2e/apps/run.sh`; it prints one `MEASURE` line per number it takes.
 */

test.describe.configure({ mode: 'serial' })

const measure = (name: string, value: string) => console.log(`MEASURE ${name}: ${value}`)
const spread = (values: number[]) => `min ${Math.min(...values)} ms, max ${Math.max(...values)} ms, ${values.length} samples`

const apps = () => path.join(instanceHome(), 'apps')
const MEAL = 'meal-prep'

interface Step { id: string; title: string; status: string; endsAt: number | null; updatedAt: number; labelled: boolean; swap: string | null; addedBy: string | null }

/** The app's steps as the command line prints them. */
const steps = () => (JSON.parse(cli('app', MEAL, 'state', 'steps')) as { value: Step[] }).value
const stepNamed = (title: string) => steps().find((step) => step.title === title)!

async function addStep(title: string, extra: string[] = [], sessionId?: string): Promise<Step> {
  const added = await run(['app', MEAL, 'addStep', '--title', title, '--minutes', '1', ...extra], { sessionId })
  expect(added.code, added.output).toBe(0)
  return JSON.parse(added.output) as Step
}

const errors: string[] = []
function watch(page: Page): Page {
  page.on('pageerror', (error) => errors.push(error.message))
  return page
}
const signedIn = async (browser: Browser, route: string, size = DESKTOP) => watch(await open(browser, size, route))
const close = (...pages: Page[]) => Promise.all(pages.map((page) => page.context().close()))

const fullView = (page: Page) => page.locator(`[data-app-view="${MEAL}"]`)
/** Returns as the text is drawn, looked for every frame: an assertion's own retries are too far apart to time by. */
const drawn = (page: Page, text: string) => page.waitForFunction((wanted) => document.body.innerText.includes(wanted), text, { polling: 'raf', timeout: 15_000 })
const row = (page: Page, title: string) => fullView(page).locator('div', { hasText: title }).last()

test.afterAll(() => expect(errors).toEqual([]))

/** What an agent was given while the instance had no apps (SC-005). */
let bare: Record<string, string>

test('SC-005, before any app is installed', async ({ browser }) => {
  // The other specs of this folder leave apps behind; none of them may count here.
  // App by app: the gateway watches the folder itself, and replacing that would end live reload until a restart.
  const aside = path.join(instanceHome(), 'apps-aside')
  fs.mkdirSync(aside, { recursive: true })
  const move = (from: string, to: string) => { for (const id of fs.readdirSync(from)) fs.renameSync(path.join(from, id), path.join(to, id)) }
  fs.mkdirSync(apps(), { recursive: true })
  move(apps(), aside)
  const page = await signedIn(browser, '/')
  await expect.poll(async () => (await api<unknown[]>(page, '/api/apps')).body.length).toBe(0)
  bare = await agentContext(page, 'context-probe-bare')
  move(aside, apps())
  fs.rmdirSync(aside)
  await close(page)
})

test('step 2: the example is copied into the instance', () => {
  fs.cpSync(path.resolve('examples/apps/meal-prep'), path.join(apps(), MEAL), { recursive: true })
})

test('step 3: check passes, and names a type error and a gateway file the page reaches', async () => {
  const clean = await run(['app', 'check', MEAL])
  expect(clean.code, clean.output).toBe(0)
  expect(clean.output).toContain('exports: default, Panel, server(7)')
  expect(clean.output).toContain('0 errors')

  const copy = path.join(instanceHome(), 'broken', MEAL)
  const broken = async (file: string, from: string, to: string) => {
    fs.rmSync(copy, { recursive: true, force: true })
    fs.cpSync(path.join(apps(), MEAL), copy, { recursive: true })
    const text = fs.readFileSync(path.join(copy, file), 'utf8')
    expect(text).toContain(from)
    fs.writeFileSync(path.join(copy, file), text.replace(from, to))
    return run(['app', 'check', copy])
  }
  const typed = await broken('app.tsx', 'addStep({ title, minutes: 10 })', "addStep({ title, minutes: '10' })")
  expect(typed.code).toBe(1)
  expect(typed.output).toMatch(/app\.tsx:\d+:\d+ +error +TS2322/)

  await broken('ui/StepRow.tsx', '<span>{step.title}</span>', '<span>{step.title} {String(isPrinterReachable)}</span>')
  const row = path.join(copy, 'ui/StepRow.tsx')
  fs.writeFileSync(row, `import { isPrinterReachable } from '../printer.server'\n${fs.readFileSync(row, 'utf8')}`)
  const reached = await run(['app', 'check', copy])
  expect(reached.code).toBe(1)
  expect(reached.output).toContain('app.tsx imports ui/StepRow.tsx imports printer.server.ts, which is a gateway-only file')
  fs.rmSync(path.dirname(copy), { recursive: true, force: true })
})

/** The agent session that runs step 6, and so the one a timer tells. */
let agent = ''

test('steps 4 to 6: enable, list, help and a call from the command line', async ({ browser }) => {
  const page = await signedIn(browser, '/')
  const created = await api<{ id: string }>(page, '/api/sessions', { prompt: 'Plan dinner with me.' })
  expect(created.status).toBeLessThan(300)
  agent = created.body.id
  await close(page)
  expect((await run(['app', 'enable', MEAL])).code).toBe(0)
  await expect.poll(() => cli('app', 'list')).toMatch(/meal-prep\s+ok/)
  const help = cli('app', MEAL, 'help')
  expect(help).toContain('Tracks a cooking session')
  for (const fn of ['addStep', 'startStep', 'moveStep', 'startNext', 'finishStep', 'freeze', 'suggestSwap']) expect(help).toMatch(new RegExp(`${fn} .*\\n +input:`))

  const added = await addStep('Roast chicken thighs', ['--oven'], agent)
  expect(added.id).toMatch(/^\w{8}$/)
  const refused = await run(['app', MEAL, 'addStep', '--title', 'Nothing', '--minutes', '0'])
  expect(refused.code).not.toBe(0)
  expect(refused.output).toContain('minutes must be 1..600')
})

test('step 7: the rail opens and folds the panel, and the full view opens from it or by dragging', async ({ browser }) => {
  const page = await signedIn(browser, '/')
  const item = page.getByTestId('rail-items').getByLabel('Meal prep', { exact: true })
  const panel = page.getByTestId('app-panel')
  await expect(page.getByTestId('rail-items').locator(`[data-app-icon="${MEAL}"]`)).toBeVisible()
  await item.click()
  await expect(panel).toContainText('Printer offline')
  await shot(page, 'desktop-panel')
  await item.click()
  await expect(page.locator('[inert] [data-testid="app-panel"]')).toHaveCount(1)
  await item.click()
  await panel.getByRole('link', { name: 'Open full view' }).click()
  await expect(page).toHaveURL(/\/apps\/meal-prep$/)
  await expect(fullView(page)).toContainText('Roast chicken thighs')
  await shot(page, 'desktop-full-view')

  await page.goto('/')
  const strip = page.locator('[data-pane-tab-group]').first()
  const appTabs = strip.getByRole('tab', { name: 'Meal prep' })
  // The full view opened above is still a tab. An app may have several, so dragging it in adds one and shows that.
  await expect(appTabs).toHaveCount(1)
  await item.dragTo(strip)
  await expect(appTabs).toHaveCount(2)
  await expect(strip.locator(`[data-app-icon="${MEAL}"]`)).toHaveCount(2)
  await expect(strip.getByRole('tab', { name: 'Meal prep', selected: true })).toHaveCount(1)
  await expect(fullView(page)).toContainText('Roast chicken thighs')
  await close(page)
})

test('step 8, SC-003: a change shows in another browser within a second', async ({ browser }) => {
  const [starter, other] = [await signedIn(browser, '/apps/meal-prep'), await signedIn(browser, '/apps/meal-prep')]
  await expect(fullView(other)).toContainText('Roast chicken thighs')
  const times: number[] = []
  for (let n = 0; n < 10; n++) {
    const title = `Wash herbs ${n}`
    const since = Date.now()
    const added = await api(starter, '/api/apps/meal-prep/call/addStep', { title, minutes: 1 })
    expect(added.status).toBe(200)
    await drawn(other, title)
    times.push(Date.now() - since)
  }
  await addStep('Boil rice')
  const since = Date.now()
  await row(starter, 'Boil rice').getByRole('button', { name: 'Start' }).click()
  await other.waitForFunction(() => /Boil rice\s*running/.test((document.body.innerText)), undefined, { polling: 'raf' })
  times.push(Date.now() - since)
  measure('SC-003 change to another screen', spread(times))
  expect(Math.max(...times)).toBeLessThan(1_000)
  await shot(other, 'desktop-running-elsewhere')
  await close(starter, other)
})

test('step 9, SC-002: an edit shows on the open page within two seconds, with the step still counting', async ({ browser }) => {
  const page = await signedIn(browser, '/apps/meal-prep')
  await addStep('Simmer sauce')
  await row(page, 'Simmer sauce').getByRole('button', { name: 'Start' }).click()
  await expect(row(page, 'Simmer sauce')).toContainText('running')
  await page.evaluate(() => { (window as { marked?: boolean }).marked = true })
  const left = async () => {
    const [, minutes, seconds] = /(\d+):(\d\d)/.exec(await row(page, 'Simmer sauce').innerText()) ?? []
    return Number(minutes) * 60 + Number(seconds)
  }
  const before = await left()
  const times: number[] = []
  let title = 'Meal prep'
  for (let n = 1; n <= 5; n++) {
    const next = `Meal prep, take ${n}`
    const since = Date.now()
    editApp(MEAL, 'app.tsx', `<CardTitle>${title}</CardTitle>`, `<CardTitle>${next}</CardTitle>`)
    await drawn(page, next)
    times.push(Date.now() - since)
    title = next
  }
  editApp(MEAL, 'app.tsx', `<CardTitle>${title}</CardTitle>`, '<CardTitle>Meal prep</CardTitle>')
  measure('SC-002 edit to screen', spread(times))
  expect(Math.max(...times)).toBeLessThan(2_000)
  await expect(row(page, 'Simmer sauce')).toContainText('running')
  await expect.poll(left).toBeLessThan(before)
  expect(await page.evaluate(() => (window as { marked?: boolean }).marked)).toBe(true)
  await close(page)
})

test('step 10: on a phone the app is on More, can be pinned, and the rail order is kept in config.yaml', async ({ browser }) => {
  const phone = await signedIn(browser, '/more', PHONE)
  await expect(phone.getByRole('link', { name: 'Meal prep' })).toBeVisible()
  await expect(phone.getByRole('link', { name: 'Meal prep' }).locator(`[data-app-icon="${MEAL}"]`)).toBeVisible()
  await shot(phone, 'phone-more')
  await phone.goto('/settings/navigation')
  const bar = () => phone.getByRole('list', { name: 'bottom bar' })
  const add = phone.getByRole('combobox', { name: 'Add to the bottom bar' })
  const pick = () => add.selectOption({ label: 'Meal prep' })
  await expect(bar()).toBeVisible()
  // The bar holds four places: with fewer than four taken the app lands on it, the fifth lands on More.
  while ((await bar().getByRole('listitem').count()) > 3) await bar().getByRole('button', { name: /^Remove / }).last().click()
  await pick()
  const dock = phone.getByRole('navigation', { name: 'Primary' })
  await expect(dock.getByRole('link', { name: 'Meal prep' })).toBeVisible()
  await shot(phone, 'phone-pinned')

  await bar().getByRole('button', { name: 'Remove Meal prep from the bottom bar' }).click()
  while ((await bar().getByRole('listitem').count()) < 4) {
    const other = await add.locator('option:not([disabled])').filter({ hasNotText: 'Meal prep' }).first().innerText()
    await add.selectOption({ label: other })
  }
  await pick()
  await expect(bar().getByRole('listitem').filter({ hasText: 'Meal prep' })).toContainText('on More')
  await expect(dock.getByRole('link', { name: 'Meal prep' })).toHaveCount(0)
  await expect.poll(configText).toContain('app:meal-prep')
  await phone.getByRole('button', { name: 'Reset the bottom bar to the default order' }).click()

  const desk = await signedIn(browser, '/settings/navigation')
  const rail = desk.getByRole('list', { name: 'sidebar' })
  const entry = rail.getByRole('listitem').filter({ hasText: 'Meal prep' })
  await entry.locator('[data-nav-move="up"]').click()
  await expect.poll(() => /sidebar:\s*(\n\s*- .*)+|sidebar: \[.*\]/.exec(configText())?.[0] ?? '').toContain('app:meal-prep')
  await shot(desk, 'desktop-navigation')
  await desk.getByRole('button', { name: 'Reset the sidebar to the default order' }).click()
  await close(phone, desk)
})

test('step 11, SC-004, SC-007: a step started on the phone counts down on the desktop and tells the session that added it', async ({ browser }) => {
  test.setTimeout(150_000)
  for (const step of steps()) await run(['app', MEAL, 'finishStep', '--id', step.id])
  const laptop = await signedIn(browser, '/apps/meal-prep')
  const added = await addStep('Rest the dough', [], agent)

  const phone = await signedIn(browser, '/apps/meal-prep', PHONE)
  await row(phone, 'Rest the dough').getByRole('button', { name: 'Start' }).click()
  await expect(row(laptop, 'Rest the dough')).toContainText(/running.*0:5\d|running.*1:00/s)
  const due = stepNamed('Rest the dough').endsAt!
  await shot(phone, 'phone-running')
  await expect(row(laptop, 'Rest the dough')).toContainText('done', { timeout: 90_000 })
  const late = stepNamed('Rest the dough').updatedAt - due
  await expect(laptop.getByText('Rest the dough is done')).toBeVisible()
  await shot(laptop, 'desktop-timer-done')
  measure('SC-004 a one-minute step, done after its due time', `${late} ms`)
  expect(late).toBeLessThan(1_000)
  expect(added.id).toBeTruthy()
  await expect.poll(async () => JSON.stringify((await api(laptop, `/api/sessions/${agent}`)).body), { timeout: 20_000 }).toContain('Timer finished: Rest the dough.')
  await close(laptop, phone)
})

test('a step tells the session that added it, and not one that added another', async ({ browser }) => {
  test.setTimeout(150_000)
  for (const step of steps()) await run(['app', MEAL, 'finishStep', '--id', step.id])
  const page = await signedIn(browser, '/apps/meal-prep')
  const created = await api<{ id: string }>(page, '/api/sessions', { prompt: 'Another day, another dinner.' })
  expect(created.status).toBeLessThan(300)
  await addStep('Proof the bread', [], created.body.id)
  expect(stepNamed('Proof the bread').addedBy).toBe(created.body.id)
  await row(page, 'Proof the bread').getByRole('button', { name: 'Start' }).click()
  const messages = async (id: string) => JSON.stringify((await api(page, `/api/sessions/${id}`)).body)
  await expect.poll(() => messages(created.body.id), { timeout: 100_000 }).toContain('Timer finished: Proof the bread.')
  expect(await messages(agent)).not.toContain('Proof the bread')

  // One added from the page has no session to tell.
  const added = await api(page, '/api/apps/meal-prep/call/addStep', { title: 'Toast the seeds', minutes: 1 })
  expect(added.status).toBe(200)
  expect(stepNamed('Toast the seeds').addedBy).toBeNull()
  await close(page)
})

/** Timers of any length, which the example's whole minutes do not give: each firing is written down. */
const TIMERS = `import { internal, shared, type AppServerContext } from '@hundredfold/app'

export const meta = { name: 'Timer probe' }
export const fired = shared.list<{ tag: string; fireId: string; late: number; lateMs: number }>('fired')

export const server = {
  async arm({ tag, ms, hold }: { tag: string; ms: number; hold?: number }, ctx: AppServerContext) {
    await ctx.timers.after(ms, 'ring', { tag, due: Date.now() + ms, hold: hold ?? 0 }, { key: tag })
  },
  ring: internal(async ({ tag, due, hold }: { tag: string; due: number; hold: number }, ctx: AppServerContext) => {
    if (ctx.caller.kind !== 'timer') return
    await fired.push({ tag, fireId: ctx.caller.fireId, late: Date.now() - due, lateMs: ctx.caller.lateMs ?? 0 })
    if (hold && !(await ctx.storage.get('held'))) {
      await ctx.storage.set('held', true)
      await new Promise((resolve) => setTimeout(resolve, hold))
    }
  }),
}
`

const fired = () => (JSON.parse(cli('app', 'timer-probe', 'state', 'fired')) as { value: Array<{ tag: string; fireId: string; late: number; lateMs: number }> }).value
const arm = (tag: string, ms: number, hold?: number) => cli('app', 'timer-probe', 'arm', '--json', JSON.stringify({ tag, ms, ...(hold ? { hold } : {}) }))

test('SC-004: timers fire within a second, once, and survive a restart', async () => {
  test.setTimeout(150_000)
  fs.mkdirSync(path.join(apps(), 'timer-probe'), { recursive: true })
  writeAppFile('timer-probe', 'app.tsx', TIMERS)
  expect((await run(['app', 'enable', 'timer-probe'])).code).toBe(0)
  for (let n = 0; n < 20; n++) arm(`t${n}`, 1_500 + n * 370)
  await expect.poll(() => fired().length, { timeout: 30_000 }).toBe(20)
  const late = fired().map((entry) => entry.late)
  measure('SC-004 twenty timers, fired after their due time', spread(late))
  expect(Math.max(...late)).toBeLessThan(1_000)

  // Due while the gateway is down.
  arm('down', 5_000)
  sandbox('stop')
  await new Promise((resolve) => setTimeout(resolve, 7_000))
  sandbox('start')
  await expect.poll(() => fired().filter((entry) => entry.tag === 'down').length, { timeout: 30_000 }).toBe(1)

  // Running when the gateway stops.
  arm('held', 500, 20_000)
  await expect.poll(() => fired().filter((entry) => entry.tag === 'held').length).toBe(1)
  sandbox('stop')
  sandbox('start')
  await expect.poll(() => fired().filter((entry) => entry.tag === 'held').length, { timeout: 30_000 }).toBe(2)
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  const once = fired().filter((entry) => entry.tag === 'down')
  expect(once).toHaveLength(1)
  expect(once[0]!.lateMs).toBeGreaterThan(0)
  const again = fired().filter((entry) => entry.tag === 'held')
  expect(again).toHaveLength(2)
  expect(again[1]!.fireId).toBe(again[0]!.fireId)
  measure('SC-004 across a restart', `the timer due while down fired once, ${once[0]!.lateMs} ms late; the interrupted one fired again with the same fire id`)
  expect((await run(['app', 'disable', 'timer-probe'])).code).toBe(0)
})

test('step 12: the webhook address from Settings labels a step, and stops working once replaced', async ({ browser }) => {
  const page = await signedIn(browser, '/settings/apps')
  await page.getByRole('button', { name: 'Show the webhooks of Meal prep' }).click()
  await expect(page).toHaveURL(/\/settings\/apps\?webhooks=meal-prep$/)
  await expect(page.getByTestId('webhook-address-printed')).toContainText('••••')
  await shot(page, 'desktop-webhooks')
  await page.getByRole('button', { name: 'Reveal the printed address' }).click()
  const address = (await page.getByTestId('webhook-address-printed').innerText()).trim()
  expect(page.url()).not.toContain(address.split('/').pop()!)
  const { id } = await addStep('Box the curry')
  const post = async (to: string) => (await fetch(to, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stepId: id }) })).status
  expect(await post(address)).toBe(204)
  await expect.poll(() => stepNamed('Box the curry').labelled).toBe(true)
  expect(await post(`${address.slice(0, -4)}abcd`)).toBe(404)
  expect(cli('app', MEAL, 'webhooks', '--history', 'printed')).toContain('204')
  await page.reload()
  await page.getByTestId('webhook-printed').getByRole('button', { name: 'Show the calls of printed' }).click()
  await expect(page.getByTestId('webhook-printed')).toContainText('204')
  await shot(page, 'desktop-webhook-history')

  await page.getByRole('button', { name: 'Replace the printed address' }).click()
  await page.getByRole('button', { name: 'Make new address' }).click()
  await expect(page.getByText('The old one no longer works.')).toBeVisible()
  expect(await post(address)).toBe(404)
  await close(page)
})

test('the webhooks screen has its own address: Back returns to the list and a reload stays, on a phone too', async ({ browser }) => {
  for (const size of [DESKTOP, PHONE]) {
    const page = await signedIn(browser, '/settings/apps', size)
    const open = page.getByRole('button', { name: 'Show the webhooks of Meal prep' })
    await open.click()
    await expect(page.getByTestId('webhook-printed')).toBeVisible()
    await page.reload()
    await expect(page.getByTestId('webhook-printed')).toBeVisible()
    await shot(page, size === PHONE ? 'phone-webhooks' : 'desktop-webhooks-reloaded')
    await page.goBack()
    await expect(open).toBeVisible()
    await expect(page).toHaveURL(/\/settings\/apps$/)
    await open.click()
    await page.getByRole('button', { name: 'All apps' }).click()
    await expect(open).toBeVisible()
    await expect(page).toHaveURL(/\/settings\/apps$/)
    await page.goForward()
    await expect(page.getByTestId('webhook-printed')).toBeVisible()
    await close(page)
  }
})

test('step 13: the printer address from the settings form, ready and then offline', async ({ browser }) => {
  test.setTimeout(150_000)
  const printer = http.createServer((_request, response) => response.end('ok'))
  await new Promise<void>((done) => printer.listen(0, '127.0.0.1', done))
  const address = `http://127.0.0.1:${(printer.address() as AddressInfo).port}`
  const page = await signedIn(browser, '/settings/apps')
  await page.getByRole('button', { name: 'Show the settings of Meal prep' }).click()
  await page.getByLabel('Label printer address').fill(address)
  await shot(page, 'desktop-settings-form')
  await page.getByRole('button', { name: /^Save/ }).click()
  let since = Date.now()
  await page.goto('/')
  await page.getByTestId('rail-items').getByLabel('Meal prep', { exact: true }).click()
  const panel = page.getByTestId('app-panel')
  await expect(panel).toContainText('Printer ready', { timeout: 32_000 })
  measure('step 13 saved address to "Printer ready"', `${Date.now() - since} ms`)
  printer.closeAllConnections()
  printer.close()
  since = Date.now()
  await expect(panel).toContainText('Printer offline', { timeout: 32_000 })
  measure('step 13 printer stopped to "Printer offline"', `${Date.now() - since} ms`)
  await close(page)
})

test('step 14: a function that never returns is cut off at 30 s while everything else answers', async ({ browser }) => {
  test.setTimeout(90_000)
  const page = await signedIn(browser, '/apps/meal-prep')
  const other = 'async freeze({ meal, portions }: FreezeInput): Promise<FreezerEntry> {'
  editApp(MEAL, 'app.tsx', other, `${other}\n    if (meal === 'forever') while (true) {}`)
  fs.mkdirSync(path.join(apps(), 'echo'), { recursive: true })
  fs.writeFileSync(path.join(apps(), 'echo', 'app.tsx'), "export const server = { async say(input: { word: string }) { return input.word } }\n")
  expect((await run(['app', 'enable', 'echo'])).code).toBe(0)

  const since = Date.now()
  let ended = 0
  const stuck = run(['app', MEAL, 'freeze', '--meal', 'forever', '--portions', '1']).then((result) => {
    ended = Date.now() - since
    return result
  })
  const times: number[] = []
  while (!ended) {
    for (const url of ['/api/apps/echo/call/say', '/api/status']) {
      const from = Date.now()
      const answer = await api(page, url, url.endsWith('say') ? { word: 'hi' } : undefined)
      expect(answer.status).toBe(200)
      times.push(Date.now() - from)
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const result = await stuck
  expect(result.code).not.toBe(0)
  expect(result.output).toMatch(/30 s|30000|timed? ?out/i)
  measure('step 14 stuck call cut off after', `${ended} ms`)
  measure('step 14 other apps and the dashboard meanwhile', spread(times))
  expect(Math.max(...times)).toBeLessThan(1_000)
  const next = await run(['app', MEAL, 'freeze', '--meal', 'Lentil soup', '--portions', '1'])
  expect(next.code, next.output).toBe(0)
  editApp(MEAL, 'app.tsx', "\n    if (meal === 'forever') while (true) {}", '')
  await close(page)
})

test('step 15: "suggest a swap" runs a side session and its answer appears on the step', async ({ browser }) => {
  const page = await signedIn(browser, '/apps/meal-prep')
  const added = await run(['app', MEAL, 'addStep', '--json', JSON.stringify({ title: 'Spice the chicken', minutes: 1, ingredients: ['garam masala'] })])
  expect(added.code, added.output).toBe(0)
  const since = Date.now()
  await row(page, 'Spice the chicken').getByRole('button', { name: 'Swap garam masala?' }).click()
  await expect.poll(() => stepNamed('Spice the chicken').swap ?? '', { timeout: 30_000 }).toContain('fc-ok')
  await expect(fullView(page)).toContainText('fc-ok')
  measure('step 15 swap asked to answer on the step', `${Date.now() - since} ms`)
  await shot(page, 'desktop-swap')
  await close(page)
})

test('step 16, SC-006: search lists the app\'s results and the palette its command', async ({ browser }) => {
  test.setTimeout(120_000)
  cli('app', MEAL, 'freeze', '--meal', 'Chicken curry', '--portions', '4')
  const page = await signedIn(browser, '/')
  await page.getByRole('button', { name: 'Search or run a command' }).click()
  const field = page.getByRole('dialog').getByRole('textbox').or(page.getByRole('dialog').getByRole('combobox')).first()
  // Opened beside the chat list, the palette starts in the chats alone.
  await expect(field).toBeVisible()
  const scope = page.getByTestId('search-scope-pill')
  if (await scope.count()) await scope.click()
  await expect(scope).toHaveCount(0)
  await field.fill('chicken')
  const results = page.getByRole('dialog')
  await expect(results).toContainText('Chicken curry')
  await expect(results).toContainText('Roast chicken thighs')
  await expect(results).toContainText('Meal prep')
  await shot(page, 'desktop-search')
  await field.fill('>start next')
  await expect(results).toContainText('Start next step')
  await shot(page, 'desktop-palette')
  await page.keyboard.press('Escape')

  // On a phone the palette is the first entry of a chat's menu.
  const phone = await signedIn(browser, '/', PHONE)
  await phone.getByText('Design pass').first().click()
  await phone.getByRole('button', { name: 'More options' }).filter({ visible: true }).first().click()
  await phone.getByRole('menuitem', { name: /^Search/ }).click()
  await phone.getByRole('dialog').getByRole('textbox').or(phone.getByRole('dialog').getByRole('combobox')).first().fill('chicken')
  await expect(phone.getByRole('dialog')).toContainText('Chicken curry')
  // The sheet slides up; a picture taken before it arrives shows the chat behind.
  await phone.waitForTimeout(800)
  await shot(phone, 'phone-search')
  await close(phone)

  const search = async () => {
    const from = Date.now()
    const answer = await api(page, '/api/search/global?q=chicken')
    expect(answer.status).toBe(200)
    expect(JSON.stringify(answer.body)).toContain('Chicken curry')
    return Date.now() - from
  }
  const times = async () => {
    const taken: number[] = []
    for (let n = 0; n < 8; n++) taken.push(await search())
    return taken
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
  const alone = await times()
  for (const [id, body] of [['hangs', 'return new Promise<never[]>(() => {})'], ['spins', 'for (;;) {}']] as const) {
    fs.mkdirSync(path.join(apps(), id), { recursive: true })
    fs.writeFileSync(path.join(apps(), id, 'app.tsx'), `export async function search(query: string): Promise<never[]> { if (query) { ${body} } return [] }\n`)
    expect((await run(['app', 'enable', id])).code).toBe(0)
    const slow = await times()
    const added = median(slow) - median(alone)
    measure(`SC-006 search with an app whose search ${id}`, `${spread(slow)} (without it ${spread(alone)}); added ${added} ms typically, ${Math.max(...slow) - median(alone)} ms at worst`)
    // The 300 ms wait itself, and a little for the request around it.
    expect(added).toBeLessThan(350)
    expect((await run(['app', 'disable', id])).code).toBe(0)
  }
  await close(page)
})

test('SC-005: three apps add nothing to an agent\'s tools or prompt', async ({ browser }) => {
  for (const id of [MEAL, 'echo', 'timer-probe']) expect((await run(['app', 'enable', id])).code).toBe(0)
  const page = await signedIn(browser, '/')
  const full = await agentContext(page, 'context-probe-three')
  expect(full).toEqual(bare)
  const tools = (JSON.parse(full.tools!.slice(full.tools!.indexOf(': ') + 2)) as unknown[]).length
  measure('SC-005 an agent with no apps and with three', `same system prompt (${full.prompt!.length} characters), same ${tools} tools, same manual and skills`)
  await close(page)
})

test('step 17: an instance that had plugins is told once, loses only that config section and runs none of them', async ({ browser }) => {
  test.setTimeout(150_000)
  const home = instanceHome()
  const log = () => fs.readFileSync(path.join(home, 'logs', 'gateway.log'), 'utf8')
  const told = () => log().split('Plugins no longer load').length - 1
  const notice = (page: Page) => page.locator('[data-plugins-removed-notice]')
  const settings = async (size = DESKTOP) => {
    const page = await signedIn(browser, '/settings', size)
    await expect(page.getByRole('heading', { name: 'Settings' }).first()).toBeVisible()
    return page
  }
  expect(told()).toBe(0)

  // A start stamps the version back into a file Settings has rewritten; let that happen before the file is read.
  sandbox('stop')
  sandbox('start')
  sandbox('stop')
  const before = configText()
  const plugin = path.join(home, 'plugins', 'hello')
  fs.mkdirSync(plugin, { recursive: true })
  fs.writeFileSync(path.join(plugin, 'plugin.json'), JSON.stringify({ id: 'hello', name: 'Hello', version: '1.0.0', client: 'client.js', server: 'server.mjs' }))
  fs.writeFileSync(path.join(plugin, 'client.js'), 'window.__pluginRan = true\n')
  // Writes a mark as soon as it is imported.
  fs.writeFileSync(path.join(plugin, 'server.mjs'), "import fs from 'node:fs'\nfs.writeFileSync(new URL('../../plugin-ran', import.meta.url), '')\nexport default () => []\n")
  writeConfig(`${before}plugins:\n  enabled:\n    - hello\n`)
  sandbox('start')

  expect(configText()).toBe(before)
  const page = await settings()
  await expect(notice(page)).toHaveCount(1)
  await expect(notice(page)).toContainText('Plugins no longer load')
  await shot(page, 'desktop-plugins-notice')
  const phone = await settings(PHONE)
  await expect(notice(phone)).toBeVisible()
  await shot(phone, 'phone-plugins-notice')

  expect((await api(page, '/api/plugins')).status).toBe(404)
  expect(await page.evaluate(() => '__pluginRan' in window)).toBe(false)
  expect(fs.existsSync(path.join(home, 'plugin-ran'))).toBe(false)
  expect(fs.existsSync(path.join(plugin, 'server.mjs'))).toBe(true)
  expect(told()).toBe(1)

  await notice(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(notice(page)).toHaveCount(0)
  await close(page, phone)
  sandbox('stop')
  sandbox('start')
  const later = await settings()
  expect((await api<{ pending: boolean }>(later, '/api/notices/plugins-removed')).body.pending).toBe(false)
  await expect(notice(later)).toHaveCount(0)
  expect(told()).toBe(1)
  await close(later)
})
