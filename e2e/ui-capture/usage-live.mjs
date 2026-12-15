// Drives Settings > Token analytics in the sandbox the way a person does, and checks what it shows:
//
//   node usage-live.mjs <sandbox-home> <base-url> <out-dir>
//
// The command opens the screen from the chat page and from another Settings section; so does the Settings list, and a
// phone's list; a filter change changes the address and sends exactly one request; Reload, Back and switching tabs
// away and back keep the filters; Clear all resets them; a range command run on the screen changes only the range; no
// page scrolls sideways at 320px. By default the gateway's answer is the fixture (usage-fixture.mjs); with
// HUNDREDFOLD_USAGE_LIVE=real the sandbox's own endpoint answers, which is the check that the screen and the gateway
// agree. Exits non-zero when a check fails. Run it through scripts/capture-ui.sh with
// HUNDREDFOLD_CAPTURE_TOOL=usage-live.mjs and HUNDREDFOLD_CAPTURE_BROWSER=chromium. It drives the built web app, so
// build first: an old packages/hundredfold/dist/web is tested as happily as a new one.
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

async function openPage(viewport) {
  const context = await browser.newContext({
    viewport, colorScheme: 'light', serviceWorkers: 'block', extraHTTPHeaders: authHeaders(sandboxHome),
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
    await page.route('**/api/usage/analytics*', (route) => route.fulfill({ json: usageAnswer(route.request().url(), 'data') }))
  }
  return { context, page, requests }
}

const where = (page) => { const url = new URL(page.url()); return url.pathname + url.search }
const screenUp = (page) => page.getByRole('heading', { name: 'Token analytics', level: 2 }).waitFor({ timeout: 15_000 })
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

async function opening(page) {
  await page.goto(`${baseUrl}/?session=${fixtures.chatSession}`, { waitUntil: 'networkidle' })
  await page.locator(`[data-chat-pane-session="${fixtures.chatSession}"]`).waitFor({ timeout: 15_000 })
  await runCommand(page, 'Token Analytics', 'open-token-analytics')
  await screenUp(page)
  await figuresUp(page)
  check('the command opens the screen from the chat page', where(page) === '/settings/usage', where(page))

  await runCommand(page, 'Token Analytics: Last 7', 'token-analytics-7d')
  await page.waitForFunction(() => location.search.includes('range=7d'))
  await figuresUp(page)
  check('the 7-day command sets the range in the address', where(page) === '/settings/usage?range=7d', where(page))
  const sevenDays = await tokensTile(page)

  await page.goto(`${baseUrl}/settings/engines`, { waitUntil: 'networkidle' })
  await page.locator('[data-settings-section="engines"]').waitFor({ timeout: 15_000 })
  await runCommand(page, 'Token Analytics: Last 90', 'token-analytics-90d')
  await screenUp(page)
  check('the command opens the screen from another Settings section', where(page) === '/settings/usage?range=90d', where(page))

  await page.goto(`${baseUrl}/settings/appearance`, { waitUntil: 'networkidle' })
  await page.getByRole('link', { name: 'Token analytics' }).click()
  await screenUp(page)
  await figuresUp(page)
  check('the Settings list opens the screen', where(page) === '/settings/usage', where(page))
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
  check('a date preset changes the address and sends one request', requests.length === before + 1 && where(page) === '/settings/usage?range=7d', `${requests.length - before} requests, ${where(page)}`)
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
  check('the address holds the filter', where(page) === '/settings/usage?range=7d&engine=claude', where(page))

  await page.getByRole('button', { name: /Cache read/ }).click()
  check('the legend writes hide= and sends no request', where(page).endsWith('&hide=cacheRead') && requests.length === beforeEngine + 1, where(page))
}

/** Away and back (the tab carries the address's query), Reload, Back, and Clear all. */
async function persisting(page) {
  const filtered = where(page)
  await page.screenshot({ path: path.join(outDir, 'live-desktop-filtered.png') })
  await page.locator('nav[aria-label="Primary"]').getByRole('link', { name: 'Todos', exact: true }).click()
  await page.getByTestId('todo-board-scroll').waitFor({ timeout: 15_000 }).catch(() => {})
  await page.locator('nav[aria-label="Primary"]').getByRole('link', { name: 'Settings', exact: true }).click()
  await screenUp(page)
  await figuresUp(page)
  check('switching tabs away and back keeps the filters', where(page) === filtered, where(page))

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
  check('Clear all resets the range and filters', where(page) === '/settings/usage?hide=cacheRead', where(page))
  await page.screenshot({ path: path.join(outDir, 'live-desktop-cleared.png') })
}

/** A range command run on the screen changes the range and nothing else the address holds. */
async function commandsKeepTheView(page) {
  const rest = 'bucket=week&engine=claude&hide=cacheRead'
  const run = async (name, from, title, id, expected) => {
    await page.goto(`${baseUrl}/settings/usage?${from}`, { waitUntil: 'networkidle' })
    await screenUp(page)
    await runCommand(page, title, id)
    await page.waitForFunction((want) => location.pathname + location.search === want, expected, { timeout: 5_000 }).catch(() => {})
    check(name, where(page) === expected, where(page))
  }
  await run('the 7-day command keeps the bucket, filters and legend', `range=90d&${rest}`, 'Token Analytics: Last 7', 'token-analytics-7d', `/settings/usage?range=7d&${rest}`)
  await run('the 30-day command keeps them too', `range=90d&${rest}`, 'Token Analytics: Last 30', 'token-analytics-30d', `/settings/usage?${rest}`)
  await run('the 90-day command replaces a custom range and keeps the filter', 'from=2026-10-01&to=2026-10-31&engine=codex', 'Token Analytics: Last 90', 'token-analytics-90d', '/settings/usage?engine=codex&range=90d')
}

async function desktop() {
  const { context, page, requests } = await openPage({ width: 1440, height: 900 })
  try {
    const sevenDays = await opening(page)
    await filtering(page, requests, sevenDays)
    await persisting(page)
    await commandsKeepTheView(page)
  } finally {
    await context.close()
  }
}

async function phone(width, height, label) {
  const { context, page } = await openPage({ width, height })
  try {
    await page.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' })
    await page.getByRole('link', { name: 'Token analytics' }).click()
    await screenUp(page)
    await figuresUp(page)
    check(`${label}: the Settings list opens the screen`, where(page) === '/settings/usage', where(page))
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
  } finally {
    await context.close()
  }
}

try {
  await desktop()
  await phone(390, 844, 'phone')
  await phone(320, 700, 'narrowest')
} finally {
  await browser.close()
}
if (failures.length) {
  console.error(`usage-live failed:\n  ${failures.join('\n  ')}`)
  process.exit(1)
}
