// Checks the Statistics page against the sandbox's own `GET /api/usage/analytics`, filter by filter:
//
//   node usage-real.mjs <sandbox-home> <base-url> <out-dir>
//
// It writes sessions, messages, message events, Todo comments and ledger rows of every engine, login, model, employee, department and source into the
// sandbox's database, then sets each filter to each of its values, and each range and bucket, through the screen's own
// controls. After each, every tile and every chart's table must say what the endpoint answers for the request the
// screen sent. It also checks that a newer filter drops the request before it, that Clear all resets the screen, and
// takes light and dark pictures. Exits non-zero when a check fails. Run it through scripts/capture-ui.sh with
// HUNDREDFOLD_CAPTURE_TOOL=usage-real.mjs, HUNDREDFOLD_CAPTURE_BROWSER=chromium and HUNDREDFOLD_CAPTURE_SEED_ORG=1
// (the employees and departments), after a build.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { chromium } from '@playwright/test'
import { formatCost, formatCount, formatDuration, formatExact } from '../../packages/web/src/routes/statistics/format.ts'
import { authHeaders } from './sandbox-auth.mjs'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: usage-real.mjs <sandbox-home> <base-url> <out-dir>')
fs.mkdirSync(outDir, { recursive: true })
const DAY = 86_400_000
const KINDS = ['input', 'output', 'cacheRead', 'cacheWrite']
const MESSAGE_KINDS = ['operatorToAgent', 'agentToOperator', 'agentToAgent', 'systemToAgent', 'unrecorded']
const PROBLEMS = ['notDelivered', 'turnError', 'limitStop']
const COMMENTS = ['byOperator', 'byAgents']
/** Message kinds are recorded from this many days ago; the messages before it are of no known kind. */
const KINDS_FOR_DAYS = 45

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`)
  if (!ok) failures.push(name)
}

// -- what the sandbox has recorded ------------------------------------------------------------------------------------

const RAN = [
  { engine: 'claude', model: 'claude-opus-5-5', employee: 'eng-web', source: 'cron', ledger: 'cron', account: 'claude' },
  { engine: 'codex', model: 'gpt-codex-latest', employee: 'design-visual', source: 'slack', ledger: 'connector', account: 'codex' },
  { engine: 'claude', model: 'claude-sonnet-5-5', employee: 'research-analyst', source: 'web', todo: true, ledger: 'todo', account: 'claude@ann@build-host' },
  { engine: 'claude', model: null, employee: null, source: 'delegation', ledger: 'agent', account: 'claude@bob@build-host' },
  { engine: 'codex', model: 'gpt-codex-latest', employee: 'eng-qa', source: 'web', ledger: 'web', account: 'codex@ann@build-host' },
]

/** The prompt that opens a session, by what started it. */
const ASKED = { cron: 'systemToAgent', connector: 'systemToAgent', todo: 'systemToAgent', agent: 'agentToAgent', web: 'operatorToAgent' }

/** The kind of each of a session's messages and one problem, for the days kinds are recorded, and a comment by its employee or the operator. */
function activityOf(db) {
  const event = db.prepare('INSERT INTO message_events (at_ms, session_id, kind) VALUES (?, ?, ?)')
  const comment = db.prepare("INSERT INTO work_item_comments (id, work_item_id, author_kind, author, body, created_at) VALUES (?, 'fixture-item', ?, ?, 'A line of text', ?)")
  db.pragma('foreign_keys = OFF') // the comments name no Todo
  return (i, ran, id, at) => {
    const [kind, author] = ran.employee && i % 4 ? ['employee', ran.employee] : ['operator', 'operator']
    comment.run(`wic_${i.toString(16).padStart(12, '0')}`, kind, author, new Date(at).toISOString())
    if (i / 2 >= KINDS_FOR_DAYS) return
    const answered = ran.ledger === 'agent' ? 'agentToAgent' : 'agentToOperator'
    for (let m = 0; m <= i % 4; m += 1) event.run(at + m, id, m % 2 ? answered : ASKED[ran.ledger])
    event.run(at + 5, id, PROBLEMS[i % 3])
  }
}

function record() {
  const require = createRequire(new URL('../../packages/hundredfold/package.json', import.meta.url))
  const file = fs.readdirSync(sandboxHome, { recursive: true, encoding: 'utf8' }).find((name) => path.basename(name) === 'registry.db')
  const db = new (require('better-sqlite3'))(path.join(sandboxHome, file))
  const session = db.prepare('INSERT INTO sessions (id, engine, model, source, source_ref, employee, work_item_id, status, created_at, last_activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const message = db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp) VALUES (?, ?, ?, ?, ?)')
  const turn = db.prepare(`INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, account)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const activity = activityOf(db)
  const now = Date.now() - 60_000
  for (let i = 0; i < 160; i += 1) {
    const ran = RAN[i % RAN.length]
    const at = now - Math.floor(i / 2) * DAY - (i % 2) * 60_000
    const id = crypto.randomUUID()
    const when = new Date(at).toISOString()
    session.run(id, ran.engine, ran.model, ran.source, `usage:${i}`, ran.employee, ran.todo ? 'fixture-item' : null, 'idle', when, when)
    for (let m = 0; m <= i % 4; m += 1) message.run(crypto.randomUUID(), id, m % 2 ? 'assistant' : 'user', 'A line of text', at + m)
    activity(i, ran, id, at)
    // Some turns report no tokens, some do not say which login they ran on, and some rows are tokens that belong to a turn already counted.
    const silent = i % 13 === 5
    // One login has nearly everything, all on one model, so that its bar, its model's and its engine's are all near full.
    const share = i % RAN.length === 0 ? 40 : 1
    const tokens = silent ? [null, null, null, null] : [400 + i * 3, 900 + i * 7, 60_000 + i * 900, 2_000 + i * 11].map((count) => count * share)
    turn.run(`usage-${i}`, id, ran.engine, ran.model, ran.employee, ran.ledger, at, i % 17 === 3 ? 0 : 1, 60_000 + i * 2_500, ...tokens, silent ? null : 0.11 + i / 100, i % 19 === 7 ? null : ran.account)
  }
  db.close()
}

// -- what the screen says, beside what the endpoint says --------------------------------------------------------------

/** Every figure the screen should show for an answer, in the words it shows them in. */
function expectedOf({ totals, buckets, byEngine, byModel, byAccount }) {
  const group = ({ tokens, cost, turns }) => [...KINDS.map((kind) => formatExact(tokens[kind])), formatExact(tokens.total), formatCost(cost), formatExact(turns)]
  const has = (pick) => buckets.some((entry) => pick(entry) > 0)
  const table = (filled, rows) => (filled ? rows : 'empty')
  const counted = (group, keys) => [keys.reduce((sum, key) => sum + totals[group][key], 0), ...keys.map((key) => totals[group][key])].map(formatCount)
  const countTable = (group, keys) => table(has((entry) => keys.reduce((sum, key) => sum + entry[group][key], 0)), buckets.map((entry) => keys.map((key) => formatExact(entry[group][key]))))
  // Each engine's logins, under a row for all of them when there are several.
  const accounts = byEngine.flatMap((engine) => {
    const logins = byAccount.filter((login) => login.engine === engine.key)
    return [...(logins.length > 1 ? [group(engine)] : []), ...logins.map(group)]
  })
  return {
    tiles: [totals.tokens.total, ...KINDS.map((kind) => totals.tokens[kind])].map(formatCount)
      .concat(formatCost(totals.cost), formatCount(totals.sessions), formatDuration(totals.activeMs), counted('messageKinds', MESSAGE_KINDS), counted('problems', PROBLEMS)),
    'tile-comments': counted('comments', COMMENTS),
    'chart-tokens': table(has((entry) => entry.tokens.total), buckets.map(({ tokens }) => [...KINDS.map((kind) => formatExact(tokens[kind])), formatExact(tokens.total)])),
    'chart-engines': table(byEngine.some(({ tokens }) => tokens.total > 0), byEngine.map(group)),
    'chart-models': table(byModel.some(({ tokens }) => tokens.total > 0), byModel.map(group)),
    'chart-accounts': table(byAccount.some(({ tokens }) => tokens.total > 0), accounts),
    'chart-sessions': table(has((entry) => entry.sessions), buckets.map((entry) => [formatExact(entry.sessions)])),
    'chart-active': table(has((entry) => entry.activeMs), buckets.map((entry) => [formatDuration(entry.activeMs)])),
    'chart-messages': countTable('messageKinds', ['unrecorded', ...MESSAGE_KINDS.slice(0, -1)]), // stacked, so listed, from the bottom
    'chart-problems': countTable('problems', PROBLEMS),
    'chart-comments': countTable('comments', COMMENTS),
  }
}

/** The same figures as the page shows them, each chart read from its table. */
const shownOn = (page) => page.evaluate(() => {
  const text = (id) => document.querySelector(`[data-testid="${id}"]`)
  const value = (id) => text(id).querySelector('dd')?.firstChild?.textContent ?? ''
  /** A tile's headline, then the figures under it. */
  const whole = (id) => [value(id), ...[...text(id).querySelectorAll('span[title]')].map((row) => row.lastElementChild.textContent)]
  const out = { tiles: [...whole('tile-tokens'), ...['tile-cost', 'tile-sessions', 'tile-active'].map(value), ...whole('tile-messages'), ...whole('tile-problems')], 'tile-comments': whole('tile-comments') }
  for (const id of ['chart-tokens', 'chart-engines', 'chart-models', 'chart-accounts', 'chart-sessions', 'chart-active', 'chart-messages', 'chart-problems', 'chart-comments']) {
    const card = /** @type {HTMLElement} */ (text(id))
    out[id] = card.dataset.status === 'ready' ? [...card.querySelectorAll('tbody tr')].map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent)) : card.dataset.status
  }
  return out
})

const headers = authHeaders(sandboxHome)
async function ask(url) {
  const response = await fetch(url, { headers })
  if (!response.ok) throw new Error(`the endpoint answered ${response.status} for ${url}`)
  return response.json()
}

async function openScreen(colorScheme, viewport) {
  const context = await browser.newContext({ viewport, colorScheme, serviceWorkers: 'block', extraHTTPHeaders: headers })
  await context.addInitScript((theme) => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.setItem('hundredfold-theme', theme)
  }, colorScheme)
  const page = await context.newPage()
  page.on('pageerror', (error) => failures.push(`page error: ${error.message}`))
  return { context, page }
}

const settled = async (page) => {
  await page.waitForTimeout(250)
  await page.locator('[data-testid="stat-tiles"][aria-busy="false"]').waitFor({ timeout: 15_000 })
}
const where = (page) => { const url = new URL(page.url()); return url.pathname + url.search }

async function openTables(page) {
  for (let toggles = page.getByRole('button', { name: 'Show as table' }); await toggles.count() > 0;) await toggles.first().click()
}

/** Compares every figure with the endpoint's answer to the request the screen sent last, and returns what it showed. */
async function compare(page, sent, name) {
  await settled(page)
  await openTables(page)
  const answer = await ask(sent.at(-1))
  const [expected, shown] = [expectedOf(answer), await shownOn(page)]
  const wrong = Object.keys(expected).filter((key) => JSON.stringify(expected[key]) !== JSON.stringify(shown[key]))
  check(`${name}: tiles and charts match the endpoint`, wrong.length === 0, wrong.map((key) => `${key} ${JSON.stringify(shown[key]).slice(0, 160)} not ${JSON.stringify(expected[key]).slice(0, 160)}`).join('; '))
  return shown
}

const FILTERS = { engine: 'Engine', account: 'Account', model: 'Model', employee: 'Employee', department: 'Department', source: 'Source' }
const PARTS = ['tiles', 'chart-tokens', 'chart-engines', 'chart-models', 'chart-accounts', 'chart-sessions', 'chart-active', 'chart-messages', 'chart-problems']
/** A comment has an author and no engine, login, model or source, so only these filters move the comment figures. */
const COMMENT_FILTERS = ['employee', 'department']
const COMMENT_PARTS = ['tile-comments', 'chart-comments']

/** Sets one filter to each of its values in turn, alone. */
async function eachValue(page, sent, filter, values, base) {
  const moved = new Set()
  for (const value of values) {
    const before = sent.length
    const trigger = page.locator(`button[data-filter="${FILTERS[filter]}"]`)
    // A popover closes when the page scrolls, so the scroll up to its button comes first.
    await trigger.scrollIntoViewIfNeeded()
    await page.waitForTimeout(150)
    await trigger.click()
    await page.locator(`label:has(span[title="${value}"]) input`).click()
    await page.keyboard.press('Escape')
    await page.waitForFunction((want) => new URLSearchParams(location.search).getAll(want[0]).join() === want[1], [filter, value])
    const shown = await compare(page, sent, `${filter}=${value}`)
    check(`${filter}=${value}: one request, for that value`, sent.length === before + 1 && new URL(sent.at(-1)).searchParams.getAll(filter).join() === value, `${sent.length - before} requests`)
    for (const part of [...PARTS, ...COMMENT_PARTS]) if (JSON.stringify(shown[part]) !== JSON.stringify(base[part])) moved.add(part)
    await page.getByTestId('clear-filters').click()
    await page.waitForFunction(() => location.search === '')
    await settled(page)
  }
  const expected = COMMENT_FILTERS.includes(filter) ? [...PARTS, ...COMMENT_PARTS] : PARTS
  check(`${filter}: changes every figure it applies to, and no other`, expected.length === moved.size && expected.every((part) => moved.has(part)), `moved: ${[...moved].join(', ')}; not ${expected.join(', ')}`)
}

async function rangesAndBuckets(page, sent) {
  for (const [name, query] of [['7 days', 'range=7d'], ['90 days', 'range=90d'], ['Week', 'bucket=week'], ['Month', 'bucket=month']]) {
    await page.getByRole('radio', { name, exact: true }).click()
    await page.waitForFunction((want) => location.search === `?${want}`, query)
    await compare(page, sent, name)
    await page.getByTestId('clear-filters').click()
    await page.waitForFunction(() => location.search === '')
    await settled(page)
  }
}

/** Split by login, each bar's parts are that login's tokens in the bucket, and the bars' totals do not move. */
async function splitting(page, sent) {
  await page.goto(`${baseUrl}/statistics?split=account`, { waitUntil: 'networkidle' })
  await settled(page)
  await openTables(page)
  const { buckets, byAccount } = await ask(sent.at(-1))
  const drawn = byAccount.filter(({ tokens }) => tokens.total > 0)
  const expected = buckets.map(({ tokens }, at) => [...drawn.map(({ perBucket }) => formatExact(perBucket[at].total)), formatExact(tokens.total)])
  const shown = (await shownOn(page))['chart-tokens']
  check('split by account: every bar is its logins, and its total is the same', drawn.length > 5 && JSON.stringify(shown) === JSON.stringify(expected), `${JSON.stringify(shown).slice(0, 200)} not ${JSON.stringify(expected).slice(0, 200)}`)
  const names = await page.locator('[data-testid="chart-accounts"] tbody th').allTextContents()
  for (const [label, width] of [['desktop', 1440], ['phone', 390], ['narrowest', 320]]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(300)
    await comparing(page, label)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  check('every login has a name of its own', names.length > 0 && new Set(names).size === names.length, names.join(' | '))
}

/** Bars at every level of the accounts tree are drawn to one scale, none cut off, and every total ends at one edge. */
async function comparing(page, label) {
  const rows = page.locator('[data-testid="accounts-tree"] button[aria-expanded="false"]')
  while (await rows.count() > 0) await rows.first().click()
  const drawn = await page.locator('[data-testid="accounts-tree"]').evaluate((tree) => [...tree.querySelectorAll('[data-row]')].map((row) => {
    const bar = row.querySelector('[data-series]').parentElement
    const total = [...row.querySelectorAll('span')].find((span) => /^[\d,]+$/.test(span.textContent) && !span.children.length)
    const parts = [...bar.children].map((part) => part.getBoundingClientRect())
    return { row: row.dataset.row, drawn: parts.at(-1).right - parts[0].left, tokens: Number(total.textContent.replaceAll(',', '')), right: total.getBoundingClientRect().right, inside: parts.at(-1).right <= bar.getBoundingClientRect().right + 0.5 }
  }))
  const [first] = drawn
  // A kind with any tokens is at least 1px, so a small bar can be a pixel a kind too long.
  const off = drawn.filter((row) => Math.abs(row.drawn - row.tokens * (first.drawn / first.tokens)) > KINDS.length || Math.abs(row.right - first.right) > 1 || !row.inside)
  check(`${label} accounts: bars at every level share one scale, and totals one edge`, drawn.length > 10 && off.length === 0, JSON.stringify([first, ...off]).slice(0, 600))
}

/** The gateway takes one request at a time, so a filter change must drop the request it replaces. */
async function dropping(page) {
  // A fresh page: an answer it already holds is shown again without a request.
  await page.goto(`${baseUrl}/statistics?source=web`, { waitUntil: 'networkidle' })
  await settled(page)
  const dropped = []
  page.on('requestfailed', (request) => { if (request.url().includes('/api/usage/analytics')) dropped.push(request.url()) })
  await page.route('**/api/usage/analytics*', async (route) => {
    await new Promise((done) => { setTimeout(done, 1_500) })
    await route.continue().catch(() => {}) // the page has already given it up
  })
  await page.getByRole('radio', { name: 'Week', exact: true }).click()
  await page.waitForTimeout(300)
  await page.getByRole('radio', { name: 'Month', exact: true }).click()
  await page.waitForTimeout(300)
  check('a newer filter drops the request before it', dropped.length === 1 && dropped[0].includes('bucket=week'), JSON.stringify(dropped))
  await settled(page)
  await page.unroute('**/api/usage/analytics*')
}

async function clearing(page, sent, base) {
  await page.goto(`${baseUrl}/statistics?range=90d&bucket=week&engine=claude&account=claude%40bob%40build-host&model=__none__&employee=eng-web&employee=__none__&department=engineering&department=__none__&source=agent`, { waitUntil: 'networkidle' })
  const filtered = await compare(page, sent, 'every filter at once')
  check('every filter at once is not the whole answer', JSON.stringify(filtered) !== JSON.stringify(base))
  await page.getByTestId('clear-filters').click()
  await page.waitForFunction(() => location.search === '')
  const cleared = await compare(page, sent, 'Clear all')
  check('Clear all brings back the default screen', where(page) === '/statistics' && JSON.stringify(cleared) === JSON.stringify(base), where(page))
}

async function filtering() {
  const { context, page } = await openScreen('light', { width: 1440, height: 900 })
  const sent = []
  page.on('request', (request) => { if (request.url().includes('/api/usage/analytics')) sent.push(request.url()) })
  await page.goto(`${baseUrl}/statistics`, { waitUntil: 'networkidle' })
  const base = await compare(page, sent, 'the default screen')
  const { options } = await ask(sent.at(-1))
  for (const filter of Object.keys(FILTERS)) await eachValue(page, sent, filter, options[filter], base)
  await rangesAndBuckets(page, sent)
  await splitting(page, sent)
  await dropping(page)
  await clearing(page, sent, base)
  await context.close()
}

async function pictures() {
  for (const scheme of ['light', 'dark']) for (const [name, viewport] of [['desktop', { width: 1440, height: 3500 }], ['narrow', { width: 390, height: 6000 }]]) {
    const { context, page } = await openScreen(scheme, viewport)
    await page.goto(`${baseUrl}/statistics?hide=cacheRead&split=account`, { waitUntil: 'networkidle' })
    await settled(page)
    await page.screenshot({ path: path.join(outDir, `real-${scheme}-${name}.png`) })
    await context.close()
  }
}

record()
const browser = await chromium.launch()
try {
  await filtering()
  await pictures()
} finally {
  await browser.close()
}
if (failures.length) {
  console.error(`usage-real failed:\n  ${failures.join('\n  ')}`)
  process.exit(1)
}
