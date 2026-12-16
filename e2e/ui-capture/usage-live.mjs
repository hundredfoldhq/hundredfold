// Drives the Statistics page in the sandbox the way a person does, and checks what it shows:
//
//   node usage-live.mjs <sandbox-home> <base-url> <out-dir>
//
// The command opens the screen from the chat page and from another Settings section; so does the sidebar, and a
// phone's More screen; a filter change changes the address and sends exactly one request; Reload, Back and switching tabs
// away and back keep the filters; Clear all resets them; a range command run on the screen changes only the range; in a
// split pane the paired cards stack; no page scrolls sideways at 320px, with a tooltip open or not. By default the
// gateway's answer is the fixture (usage-fixture.mjs); with HUNDREDFOLD_USAGE_LIVE=real the sandbox's own endpoint
// answers, which is the check that the screen and the gateway agree. Exits non-zero when a check fails. Run it through
// scripts/capture-ui.sh with HUNDREDFOLD_CAPTURE_TOOL=usage-live.mjs and HUNDREDFOLD_CAPTURE_BROWSER=chromium. It
// drives the built web app, so build first: an old packages/hundredfold/dist/web is tested as happily as a new one.
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { authHeaders } from './sandbox-auth.mjs'
import { usageAnswer } from './usage-fixture.mjs'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: usage-live.mjs <sandbox-home> <base-url> <out-dir>')
fs.mkdirSync(outDir, { recursive: true })
const fixtures = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))
const real = process.env.HUNDREDFOLD_USAGE_LIVE === 'real'

const browser = await chromium.launch()
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`)
  if (!ok) failures.push(name)
}

async function openPage(viewport, hasTouch = false, scenario = 'data') {
  const context = await browser.newContext({
    viewport, hasTouch, colorScheme: 'light', serviceWorkers: 'block', extraHTTPHeaders: authHeaders(sandboxHome),
  })
  await context.addInitScript(() => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.setItem('hundredfold-theme', 'light')
  })
  const page = await context.newPage()
  const requests = []
  page.on('request', (request) => { if (request.url().includes('/api/usage/analytics')) requests.push(new URL(request.url())) })
  page.on('pageerror', (error) => failures.push(`page error: ${error.message}`))
  if (!real) {
    await page.route('**/api/usage/analytics*', (route) => route.fulfill({ json: usageAnswer(route.request().url(), scenario) }))
  }
  return { context, page, requests }
}

const where = (page) => { const url = new URL(page.url()); return url.pathname + url.search }
const screenUp = (page) => page.getByRole('heading', { name: 'Statistics', level: 1 }).waitFor({ timeout: 15_000 })
/** The tiles are showing an answer, not the previous one held while the next loads. */
const figuresUp = async (page) => {
  await page.waitForTimeout(400) // the request starts a moment after the address changes
  await page.locator('[data-testid="stat-tiles"][aria-busy="false"]').waitFor({ timeout: 15_000 })
}
const tokensTile = (page) => page.getByTestId('tile-tokens').innerText()

async function runCommand(page, title, id) {
  await page.keyboard.press('F1')
  // The palette loads on first use. Typed before its input has focus, the letters are the page's own shortcuts (n, j,
  // k, c), which take the window to another chat before the command runs.
  await page.locator('input[aria-label^="Search "]:focus').waitFor({ timeout: 10_000 })
  await page.keyboard.type(title)
  await page.getByTestId(`command-row-${id}`).click({ timeout: 10_000 })
}

/** Every item of the rail can be reached in a window too short for them all, and an item's label is not cut off. */
async function shortWindow(page) {
  const size = page.viewportSize()
  await page.setViewportSize({ width: 1366, height: 600 })
  const rail = page.locator('nav[aria-label="Primary"]')
  const settings = rail.getByRole('link', { name: 'Settings', exact: true })
  await rail.getByRole('link', { name: 'Statistics', exact: true }).hover()
  await page.waitForTimeout(250)
  const label = await rail.getByRole('link', { name: 'Statistics', exact: true }).locator('.rail-reveal').evaluate((pill) => {
    const box = pill.getBoundingClientRect()
    const scroller = pill.closest('[data-testid="rail-items"]').getBoundingClientRect()
    return { shown: getComputedStyle(pill).opacity === '1', fits: box.right <= scroller.right, beside: document.elementFromPoint(box.right + 4, box.top + 4)?.closest('nav[aria-label="Primary"]') === null }
  })
  check('short window: an item\'s label shows whole, and the rail takes no click beside its icons', label.shown && label.fits && label.beside, JSON.stringify(label))
  const above = await rail.getByTestId('rail-items').evaluate((scroller) => {
    scroller.scrollTop = 0
    return scroller.querySelector('a, button').getBoundingClientRect().top - scroller.getBoundingClientRect().top
  })
  await page.mouse.wheel(0, 600)
  await page.waitForTimeout(400)
  const box = await settings.boundingBox()
  check('short window: the wheel brings Settings into view', box.y >= 0 && box.y + box.height <= 600, JSON.stringify(box))
  const below = await rail.getByTestId('rail-items').evaluate((scroller) => {
    scroller.scrollTop = scroller.scrollHeight
    return scroller.getBoundingClientRect().bottom - [...scroller.querySelectorAll('a, button')].at(-1).getBoundingClientRect().bottom
  })
  check('short window: the first and the last item keep the 4px their focus ring takes', above >= 4 && below >= 4, `${above}px above, ${below}px below`)
  await page.screenshot({ path: path.join(outDir, 'live-short-window.png') })
  await page.setViewportSize(size)
}

async function opening(page) {
  await page.goto(`${baseUrl}/?session=${fixtures.chatSession}`, { waitUntil: 'networkidle' })
  await page.locator(`[data-chat-pane-session="${fixtures.chatSession}"]`).waitFor({ timeout: 15_000 })
  await runCommand(page, 'Statistics', 'open-statistics')
  await screenUp(page)
  await figuresUp(page)
  check('the command opens the screen from the chat page', where(page) === '/statistics', where(page))

  await runCommand(page, 'Statistics: Last 7', 'statistics-7d')
  await page.waitForFunction(() => location.search.includes('range=7d'))
  await figuresUp(page)
  check('the 7-day command sets the range in the address', where(page) === '/statistics?range=7d', where(page))
  const sevenDays = await tokensTile(page)

  await page.goto(`${baseUrl}/settings/engines`, { waitUntil: 'networkidle' })
  await page.locator('[data-settings-section="engines"]').waitFor({ timeout: 15_000 })
  await runCommand(page, 'Statistics: Last 90', 'statistics-90d')
  await screenUp(page)
  check('the command opens the screen from another Settings section', where(page) === '/statistics?range=90d', where(page))

  await page.goto(`${baseUrl}/settings/appearance`, { waitUntil: 'networkidle' })
  await shortWindow(page)
  await page.locator('nav[aria-label="Primary"]').getByRole('link', { name: 'Statistics', exact: true }).click()
  await screenUp(page)
  await figuresUp(page)
  // The command left the tab on its 90-day range; the sidebar brings the tab back as it was.
  check('the sidebar opens the tab with the filters it had', where(page) === '/statistics?range=90d', where(page))
  return sevenDays
}

/** One request per filter change, and every tile moves with it. */
async function filtering(page, requests, sevenDays) {
  const before = requests.length
  const thirtyDays = await tokensTile(page)
  await page.getByRole('radio', { name: '7 days' }).click()
  await page.waitForFunction(() => location.search.includes('range=7d'))
  await figuresUp(page)
  await page.waitForTimeout(600)
  check('a date preset changes the address and sends one request', requests.length === before + 1 && where(page) === '/statistics?range=7d', `${requests.length - before} requests, ${where(page)}`)
  // A bare sandbox has recorded no tokens, so its real answer is 0 for both ranges; usage-real.mjs compares real figures.
  if (!real) check('the tiles show that answer', (await tokensTile(page)) !== thirtyDays)
  check('the 7-day tile matches the 7-day command', (await tokensTile(page)) === sevenDays)

  const beforeEngine = requests.length
  await page.getByRole('button', { name: /^Engine: all/ }).click()
  await page.getByRole('checkbox', { name: 'Claude' }).click()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => location.search.includes('engine=claude'))
  await page.waitForTimeout(800)
  check('a multi-select filter sends one request', requests.length === beforeEngine + 1, `${requests.length - beforeEngine}`)
  check('the address holds the filter', where(page) === '/statistics?range=7d&engine=claude', where(page))

  await page.getByRole('button', { name: /Cache read/ }).click()
  check('the legend writes hide= and sends no request', where(page).endsWith('&hide=cacheRead') && requests.length === beforeEngine + 1, where(page))
}

/** Two ticks quicker than the page can draw both land. */
async function quickly(page) {
  if (real) return
  await page.goto(`${baseUrl}/statistics`, { waitUntil: 'networkidle' })
  await figuresUp(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
  await page.getByRole('button', { name: /^Engine: all/ }).click()
  await page.getByRole('checkbox', { name: 'Claude' }).waitFor()
  await page.evaluate(async () => {
    const boxes = /** @type {HTMLInputElement[]} */ ([...document.querySelectorAll('[role="dialog"] input[type="checkbox"]')].slice(0, 2))
    boxes[0].click()
    await new Promise((done) => { setTimeout(done, 60) })
    boxes[1].click()
  })
  await page.waitForTimeout(1_500)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  check('two quick ticks in one filter both land', new URL(page.url()).searchParams.getAll('engine').length === 2, where(page))
  await page.keyboard.press('Escape')
  await holdsStill(page, 'desktop')
}

/** The filters stay where they are while an answer loads, and the note that says so is clear of them and the title. */
async function holdsStill(page, label) {
  const slowly = async (route) => {
    await new Promise((done) => { setTimeout(done, 1_000) })
    await route.fallback()
  }
  await page.route('**/api/usage/analytics*', slowly)
  const top = () => page.getByTestId('usage-filters').evaluate((filters) => filters.getBoundingClientRect().top)
  await page.getByTestId('usage-filters').scrollIntoViewIfNeeded()
  const still = await top()
  await page.getByRole('radio', { name: 'Month', exact: true }).click()
  await page.getByTestId('usage-updating').waitFor()
  const [note, under] = await Promise.all([page.getByTestId('usage-updating').boundingBox(), page.getByText('What agents used, not what is left').boundingBox()])
  const seen = { still, now: await top(), note: [note.y, note.y + note.height], under: under.y + under.height }
  check(`${label}: the filters do not move while an answer loads, and the note covers nothing`, seen.now === still && seen.note[1] <= still && seen.note[0] >= seen.under, JSON.stringify(seen))
  await page.screenshot({ path: path.join(outDir, `live-${label}-updating.png`) })
  await figuresUp(page)
  await page.unroute('**/api/usage/analytics*', slowly)
  await page.getByRole('radio', { name: 'Day', exact: true }).click()
  await figuresUp(page)
}

/** Away and back (the tab carries the address's query), Reload, Back, and Clear all. */
async function persisting(page) {
  const filtered = where(page)
  await page.screenshot({ path: path.join(outDir, 'live-desktop-filtered.png') })
  await page.locator('nav[aria-label="Primary"]').getByRole('link', { name: 'Todos', exact: true }).click()
  await page.getByTestId('todo-board-scroll').waitFor({ timeout: 15_000 }).catch(() => {})
  await page.locator('nav[aria-label="Primary"]').getByRole('link', { name: 'Statistics', exact: true }).click()
  await screenUp(page)
  await figuresUp(page)
  check('switching tabs away and back keeps the filters', where(page) === filtered, where(page))
  await page.locator('nav[aria-label="Primary"]').getByRole('link', { name: 'Todos', exact: true }).click()
  await page.waitForFunction(() => !location.pathname.startsWith('/statistics'))
  await runCommand(page, 'Statistics', 'open-statistics')
  await screenUp(page)
  check('the command brings the open tab back with its filters too', where(page) === filtered, where(page))

  await page.reload({ waitUntil: 'networkidle' })
  await screenUp(page)
  check('Reload keeps the filters', where(page) === filtered, where(page))
  check('the legend is still off after a reload', (await page.getByRole('button', { name: /Cache read/ }).getAttribute('aria-pressed')) === 'false')

  await page.goto(`${baseUrl}/settings/engines`, { waitUntil: 'networkidle' })
  await page.goBack({ waitUntil: 'networkidle' })
  await screenUp(page)
  check('Back returns to the screen with its filters', where(page) === filtered, where(page))

  await page.getByTestId('clear-filters').click()
  await page.waitForFunction(() => !location.search.includes('range='))
  check('Clear all resets the range and filters', where(page) === '/statistics?hide=cacheRead', where(page))
  await page.screenshot({ path: path.join(outDir, 'live-desktop-cleared.png') })
}

/** A range command run on the screen changes the range and nothing else the address holds. */
async function commandsKeepTheView(page) {
  const rest = 'bucket=week&engine=claude&hide=cacheRead'
  const run = async (name, from, title, id, expected) => {
    await page.goto(`${baseUrl}/statistics?${from}`, { waitUntil: 'networkidle' })
    await screenUp(page)
    await runCommand(page, title, id)
    await page.waitForFunction((want) => location.pathname + location.search === want, expected, { timeout: 5_000 }).catch(() => {})
    check(name, where(page) === expected, where(page))
  }
  await run('the 7-day command keeps the bucket, filters and legend', `range=90d&${rest}`, 'Statistics: Last 7', 'statistics-7d', `/statistics?range=7d&${rest}`)
  await run('the 30-day command keeps them too', `range=90d&${rest}`, 'Statistics: Last 30', 'statistics-30d', `/statistics?${rest}`)
  await run('the 90-day command replaces a custom range and keeps the filter', 'from=2026-10-01&to=2026-10-31&engine=codex', 'Statistics: Last 90', 'statistics-90d', '/statistics?engine=codex&range=90d')
}

/** The account filter and the split by keyboard alone: open, tick an engine's choice, close, and the focus returns. */
async function accountsByKeyboard(page, requests) {
  await figuresUp(page)
  const before = requests.length
  const trigger = page.getByRole('button', { name: /^Account: / })
  await trigger.focus()
  await page.keyboard.press('Enter')
  const popover = page.getByRole('dialog', { name: 'Account filter' })
  await popover.waitFor({ timeout: 5_000 })
  const choice = popover.getByRole('checkbox', { name: 'All Claude accounts' })
  for (let step = 0; step < 12 && !(await choice.evaluate((el) => el === document.activeElement)); step++) await page.keyboard.press('Tab')
  check('the engine choice is reached by Tab', await choice.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Space')
  await page.waitForFunction(() => new URLSearchParams(location.search).getAll('account').length === 3)
  check('Space on an engine picks all its logins and the address holds them', new URLSearchParams(new URL(page.url()).search).getAll('account').length === 3, where(page))
  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden', timeout: 5_000 })
  check('Escape closes the list and gives focus back to the button', await trigger.evaluate((el) => el === document.activeElement))
  await page.waitForTimeout(400)
  check('the choice sent one request', requests.length === before + 1, requests.slice(before).map((url) => url.search).join(' | '))

  const split = page.getByRole('radiogroup', { name: 'Split tokens over time by' })
  await split.getByRole('radio', { name: 'Account' }).focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => new URLSearchParams(location.search).get('split') === 'account')
  await page.getByTestId('series-legend').waitFor({ timeout: 5_000 })
  await page.waitForTimeout(400)
  check('the split is chosen by keyboard and sends no request', requests.length === before + 1, `${requests.length - before} requests`)
  await page.getByTestId('clear-filters').click()
  await page.waitForFunction(() => !location.search.includes('account='))
  await page.screenshot({ path: path.join(outDir, 'live-desktop-split-account.png') })
}

async function desktop() {
  const { context, page, requests } = await openPage({ width: 1440, height: 900 })
  try {
    const sevenDays = await opening(page)
    await filtering(page, requests, sevenDays)
    await persisting(page)
    await commandsKeepTheView(page)
    await accountsByKeyboard(page, requests)
    await quickly(page)
  } finally {
    await context.close()
  }
}

/** Taps marks all along a chart: each tooltip opens, stays inside the window and leaves nothing to scroll sideways. */
async function tapping(page, label) {
  for (const [id, mark] of [['chart-tokens', '[data-bucket]'], ['chart-messages', '[data-bucket]'], ['chart-models', '[data-row]']]) {
    const marks = page.getByTestId(id).locator(mark)
    const count = await marks.count()
    const wrong = []
    for (const at of [...new Set([0, 0.15, 0.3, 0.5, 0.7, 0.8, 0.9, 1].map((share) => Math.round(share * (count - 1))))]) {
      await marks.nth(at).scrollIntoViewIfNeeded()
      await marks.nth(at).tap()
      await page.getByTestId(id).getByTestId('chart-tooltip').waitFor({ timeout: 5_000 })
      const { left, right, page: wide } = await page.evaluate(() => {
        const box = document.querySelector('[data-testid="chart-tooltip"]').getBoundingClientRect()
        let wide = 0
        for (let el = document.querySelector('[data-testid="usage-section"]'); el; el = el.parentElement) wide = Math.max(wide, el.scrollWidth - el.clientWidth)
        return { left: box.left, right: box.right - window.innerWidth, page: wide }
      })
      if (left < 0 || right > 0 || wide > 1) wrong.push({ at, left, right, wide })
    }
    check(`${label}: a tapped tooltip stays inside the window (${id})`, count > 0 && wrong.length === 0, JSON.stringify(wrong))
  }
}

/** A narrow pane in a wide window: the paired cards go by the pane's width, so they stack. */
async function splitPane() {
  const { context, page } = await openPage({ width: 1700, height: 1000 })
  try {
    await page.goto(`${baseUrl}/?session=${fixtures.chatSession}`, { waitUntil: 'networkidle' })
    await page.locator(`[data-chat-pane-session="${fixtures.chatSession}"]`).waitFor({ timeout: 15_000 })
    await runCommand(page, 'Split Right', 'split-right')
    // The new pane takes the focus when it has mounted; a command run before then is lost to it.
    await page.locator('[data-chat-pane-session="new"] [data-chat-textarea]:focus').waitFor({ timeout: 15_000 })
    await page.waitForTimeout(500)
    await runCommand(page, 'Statistics', 'open-statistics')
    await screenUp(page)
    await figuresUp(page)
    const [section, engines, models] = await Promise.all(['usage-section', 'chart-engines', 'chart-models'].map((id) => page.getByTestId(id).boundingBox()))
    check('a split pane stacks the paired cards', section.width < 680 && models.y > engines.y + engines.height - 1, JSON.stringify({ section, engines, models }))
    await page.screenshot({ path: path.join(outDir, 'live-split-pane.png') })
  } finally {
    await context.close()
  }
}

/** Every control of the page, and of an open filter list, is at least 44px tall on a phone. */
async function targetsOnPhone(page, label) {
  const small = await page.evaluate(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const roots = [...document.querySelectorAll('[data-testid="usage-section"], [role="dialog"]')]
    const controls = roots.flatMap((root) => [...root.querySelectorAll('button, [role="radio"], a[href], input:not([type="checkbox"]), label:has(input[type="checkbox"])')])
    return [...new Set(controls)].filter(visible).map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => r.height < 43.5).map(({ el, r }) => `${el.tagName} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}" ${Math.round(r.height)}px`)
  })
  check(`${label}: every control is 44px tall`, small.length === 0, small.slice(0, 6).join('; '))
}

/** The custom range's two date fields are as tall as the rest. */
async function customRangeOnPhone(page, label) {
  await page.getByRole('radiogroup', { name: 'Date range' }).getByRole('radio', { name: 'Custom' }).click()
  await page.getByTestId('custom-range').waitFor({ timeout: 5_000 })
  await page.waitForTimeout(300)
  await targetsOnPhone(page, `${label} custom range`)
}

/** A failed request shows an error with a retry, and the retry is as tall as the rest. */
async function errorOnPhone(width, height, label) {
  const { context, page } = await openPage({ width, height }, true)
  try {
    await page.unroute('**/api/usage/analytics*')
    await page.route('**/api/usage/analytics*', (route) => route.fulfill({ status: 500, json: { error: 'The gateway did not answer' } }))
    await page.goto(`${baseUrl}/statistics`, { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 15_000 })
    await targetsOnPhone(page, `${label} error`)
  } finally {
    await context.close()
  }
}

/** A long account name and host wrap; nothing of the page, an opened login or the filter list is wider than the window. */
async function accountsOnPhone(page, label) {
  const logins = page.getByTestId('chart-accounts').locator('[data-row^="login:"] > button[aria-expanded]')
  for (let at = 0; at < (await logins.count()); at++) await logins.nth(at).click()
  await page.getByRole('button', { name: /^Account: / }).click()
  await page.getByRole('dialog', { name: 'Account filter' }).waitFor({ timeout: 5_000 })
  await page.waitForTimeout(600) // the list scales in: measured mid-way, it is 5% small
  await targetsOnPhone(page, label)
  await page.getByTestId('chart-accounts').getByRole('button', { name: 'Show as table' }).click()
  const wide = await page.evaluate(() => {
    // A table is wider than a phone and scrolls inside its own region; the region itself must fit.
    const out = [...document.querySelectorAll('[data-testid="usage-section"] *, [role="dialog"] *')].filter((el) => el.closest('[role="region"] table') === null).filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1) }).map((el) => el.tagName + (el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''))
    const root = document.scrollingElement
    return { doc: root.scrollWidth - root.clientWidth, wide: [...new Set(out)].slice(0, 6) }
  })
  check(`${label}: long account names and hosts overflow nothing, logins open and the filter list too`, wide.doc <= 1 && wide.wide.length === 0, JSON.stringify(wide))
  await page.screenshot({ path: path.join(outDir, `live-${label}-accounts-open.png`) })
  await page.keyboard.press('Escape')
}

async function phone(width, height, label, scenario = 'data') {
  const { context, page } = await openPage({ width, height }, true, scenario)
  try {
    await page.goto(`${baseUrl}/more`, { waitUntil: 'networkidle' })
    await page.getByRole('link', { name: 'Statistics', exact: true }).click()
    await screenUp(page)
    await figuresUp(page)
    check(`${label}: the More screen opens the screen`, where(page) === '/statistics', where(page))
    const overflow = await page.evaluate(() => {
      const root = document.scrollingElement
      const wide = [...document.querySelectorAll('[data-testid="usage-section"] *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 1 }).map((el) => el.tagName + (el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''))
      const section = document.querySelector('[data-testid="usage-section"]')
      let scroller = section
      while (scroller && scroller.scrollWidth <= scroller.clientWidth + 1) scroller = scroller.parentElement
      return { doc: root.scrollWidth - root.clientWidth, wide: [...new Set(wide)].slice(0, 6), scroller: scroller ? scroller.tagName : null }
    })
    check(`${label}: no sideways scroll`, overflow.doc <= 1 && overflow.wide.length === 0 && !overflow.scroller, JSON.stringify(overflow))
    await page.screenshot({ path: path.join(outDir, `live-${label}.png`), fullPage: false })
    if (!real) await holdsStill(page, label)
    if (!real) await customRangeOnPhone(page, label)
    if (!real) await accountsOnPhone(page, label)
    if (!real) await tapping(page, label) // a bare sandbox has nothing recorded to tap
  } finally {
    await context.close()
  }
}

try {
  await desktop()
  await splitPane()
  await phone(390, 844, 'phone')
  await phone(320, 700, 'narrowest', 'dense')
  if (!real) await errorOnPhone(390, 844, 'phone')
} finally {
  await browser.close()
}
if (failures.length) {
  console.error(`usage-live failed:\n  ${failures.join('\n  ')}`)
  process.exit(1)
}
