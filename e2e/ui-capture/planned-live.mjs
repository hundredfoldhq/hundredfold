// The Planned line on a Todo page that stays open (plan calls C62 and C63), run against the sandbox that seeds it:
// Auto-schedule turned off and undone, Remove from calendar and Schedule it from the page, and a meeting landing on a block
// that is kept. The page is never reloaded: every change reaches it as the calendar and the Todo change.
//
//   HUNDREDFOLD_CAPTURE_TOOL=planned-live.mjs scripts/capture-ui.sh <out-dir>
//
// Exits non-zero when a check fails, and photographs the page after each step.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { firefox } from '@playwright/test'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: planned-live.mjs <sandbox-home> <base-url> <out-dir>')
fs.mkdirSync(outDir, { recursive: true })
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { token } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'gateway.json'), 'utf8'))
const { plannedTodos } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))

async function call(method, url, body) {
  const res = await fetch(baseUrl + url, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(body ? {} : { 'content-length': '1' }) }, body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`)
  return res.json()
}
const todoId = plannedTodos.scheduled
const scheduleOf = () => call('GET', `/api/work-items/${todoId}/schedule`)
const patch = async (body) => call('PATCH', `/api/work-items/${todoId}/schedule`, { expectedVersion: (await scheduleOf()).version, ...body })

const failures = []
const browser = await firefox.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce', extraHTTPHeaders: { authorization: `Bearer ${token}` } })
await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
const page = await context.newPage()
const line = page.getByTestId('rail-planned')

async function expectLine(step, pattern) {
  try {
    await page.waitForFunction(([id, source]) => new RegExp(source).test(document.querySelector(`[data-testid="${id}"]`)?.textContent ?? ''), ['rail-planned', pattern.source], { timeout: 12_000 })
    await page.screenshot({ path: path.join(outDir, `${step}.png`) })
    console.log(`PASS ${step}: ${(await line.textContent()).replace(/\s+/g, ' ').trim()}`)
  } catch {
    failures.push(`${step}: the line says ${JSON.stringify(await line.textContent().catch(() => null))}, wanted ${pattern}`)
    await page.screenshot({ path: path.join(outDir, `${step}.failed.png`) }).catch(() => {})
  }
}

try {
  await page.goto(`${baseUrl}/todos/${todoId}`, { waitUntil: 'networkidle' })
  await line.waitFor({ timeout: 20_000 })
  await line.scrollIntoViewIfNeeded()
  await expectLine('1-planned', /Planned.*and 2 more/)

  // Turned off from outside the page, then undone: the open page follows both.
  const off = await patch({ autoSchedule: false })
  await expectLine('2-auto-schedule-off', /Not scheduled: Auto-schedule is off/)
  await call('POST', `/api/calendar/changes/${off.changeId}/undo`, {})
  await expectLine('3-undone', /Planned.*and 2 more/)

  // Remove from calendar, on the page; then Undo, on the page.
  await page.getByTestId('rail-planned-remove').click()
  await expectLine('4-removed', /Not scheduled: Auto-schedule is off.*Taken off the calendar\.Undo/)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expectLine('5-removed-then-undone', /Planned.*and 2 more/)

  // Remove again, and Schedule it: the calendar plans it again with no reload.
  await page.getByTestId('rail-planned-remove').click()
  await expectLine('6-removed-again', /Not scheduled: Auto-schedule is off/)
  await page.getByTestId('rail-planned-schedule').click()
  await expectLine('7-schedule-it', /Planned/)

  // Auto-schedule off with its blocks left as an earlier version left them, and a meeting lands on the first.
  const Database = createRequire(path.join(repo, 'packages/hundredfold/package.json'))('better-sqlite3')
  const db = new Database(path.join(sandboxHome, 'sessions', 'registry.db'))
  db.prepare('UPDATE todo_schedule SET auto_schedule = 0 WHERE todo_id = ?').run(todoId)
  db.close()
  const window = new Date(); window.setDate(window.getDate() - 1); const from = window.toISOString().slice(0, 10)
  const first = (await call('GET', `/api/calendar?from=${from}&to=${new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10)}`)).blocks.find((block) => block.todoId === todoId)
  const meeting = await call('POST', '/api/calendar/busy', { start: first.start, end: first.end, title: 'Team meeting' })
  await new Promise((resolve) => setTimeout(resolve, 5000))
  const read = await call('GET', `/api/calendar?from=${from}&to=${new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10)}`)
  const kept = read.blocks.some((block) => block.id === first.id)
  const clash = read.atRisk.some((item) => item.kind === 'conflict' && item.blockId === first.id)
  if (kept && clash) console.log(`PASS 8-meeting-lands-on-a-kept-block: the block stays and At risk lists the clash (${JSON.stringify(read.atRisk.filter((item) => item.kind === 'conflict').map(({ kind, blockId, with: w }) => ({ kind, blockId, with: w })))})`)
  else failures.push(`8-meeting-lands-on-a-kept-block: kept ${kept}, listed ${clash}`)
  await page.screenshot({ path: path.join(outDir, '8-meeting-on-kept-block.png') })
  void meeting
} finally {
  await browser.close()
}
if (failures.length) {
  console.error(`planned-live failed:\n  ${failures.join('\n  ')}`)
  process.exit(1)
}
