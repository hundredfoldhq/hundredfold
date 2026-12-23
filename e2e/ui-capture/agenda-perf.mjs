// What the Agenda costs on a busy calendar, and a video of scrolling it, on a sandbox gateway.
//
//   HUNDREDFOLD_CAPTURE_TOOL=agenda-perf.mjs HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 scripts/capture-ui.sh <out-dir>
//
// It seeds the calendar with a year-end's worth of invented work (planned blocks, fixed events, repeating blocked time, deadlines, repeats),
// then reads one page of `GET /api/calendar` a few times, and opens the Agenda in Chromium at 1440x900 and at 390x844 with the CPU slowed,
// scrolls it to its end by wheel, and says how long each page took, how long the scroll took, the frames it dropped, the long tasks it
// had, and how many days were in the page at most against how many there are. Then, with nothing slowed, it records both scrolling.
// Everything is invented. Writes <out-dir>/agenda-perf.json, and a .webm for each size.
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { authHeaders } from './sandbox-auth.mjs'

/** @typedef {Window & typeof globalThis & { __gaps: number[], __tasks: number[], __max: number, __run: boolean }} PerfWindow */

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: agenda-perf.mjs <sandbox-home> <base-url> <out-dir>')
fs.mkdirSync(outDir, { recursive: true })
const headers = { ...authHeaders(sandboxHome), 'content-type': 'application/json' }
const THROTTLE = Number(process.env.HUNDREDFOLD_PERF_THROTTLE ?? 4)

async function call(method, url, body) {
  const reply = await fetch(baseUrl + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await reply.text()
  if (!reply.ok) throw new Error(`${method} ${url}: ${reply.status} ${text.slice(0, 200)}`)
  return text ? JSON.parse(text) : {}
}

/* ── The seed ───────────────────────────────────────────────────────────────── */

/** Runs the jobs a few at a time. */
async function many(jobs, width = 6) {
  for (let at = 0; at < jobs.length; at += width) await Promise.all(jobs.slice(at, at + width).map((job) => job()))
}

/** Todos the planner places over the next fortnight, and some further out with a deadline and a block of their own. */
async function seedTodos({ day, counts }) {
  const todos = []
  for (let index = 0; index < 90; index += 1) {
    todos.push(async () => {
      const { workItem } = await call('POST', '/api/work-items', { title: `Prepare the ${['report', 'summary', 'review', 'demo', 'plan', 'notes'][index % 6]} ${index + 1}`, priority: 1 + (index % 3), dueAt: day(3 + ((index * 7) % 170)) })
      const { version } = await call('GET', `/api/work-items/${workItem.id}/schedule`)
      await call('PATCH', `/api/work-items/${workItem.id}/schedule`, { expectedVersion: version, autoSchedule: true, estimateMin: [30, 45, 60, 90, 120][index % 5], estimateKind: 'confirmed', minChunkMin: 30 })
      counts.todos += 1
      if (index % 3 !== 0) return
      const offset = 20 + ((index * 5) % 150)
      await call('POST', '/api/calendar/blocks', { todoId: workItem.id, start: `${day(offset)}T${index % 2 ? '10:00' : '14:00'}`, end: `${day(offset)}T${index % 2 ? '11:30' : '15:00'}` }).catch(() => {})
      counts.blocks += 1
    })
  }
  await many(todos)
}

/** Fixed events over half a year of working days, and the lunch and stand-up that repeat. */
async function seedBusy({ day, weekday, counts }) {
  const busy = []
  for (let offset = 0; offset < 175; offset += 1) {
    if (!weekday(offset)) continue
    busy.push(() => call('POST', '/api/calendar/busy', { kind: 'event', title: `Meeting ${offset}`, start: `${day(offset)}T11:00`, end: `${day(offset)}T12:00` }).then(() => { counts.busy += 1 }))
    if (offset % 2 === 0) busy.push(() => call('POST', '/api/calendar/busy', { kind: 'event', title: `Call ${offset}`, start: `${day(offset)}T15:30`, end: `${day(offset)}T16:15` }).then(() => { counts.busy += 1 }))
  }
  const monday = [...Array(7).keys()].find((offset) => new Date(Date.now() + offset * 86_400_000).getDay() === 1)
  const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri']
  await call('POST', '/api/calendar/busy', { kind: 'unavailable', title: 'Lunch', start: `${day(monday)}T12:30`, end: `${day(monday)}T13:15`, repeat: { freq: 'weekly', interval: 1, days: weekdays } })
  await call('POST', '/api/calendar/busy', { kind: 'event', title: 'Stand-up', start: `${day(monday)}T09:00`, end: `${day(monday)}T09:15`, repeat: { freq: 'weekly', interval: 1, days: weekdays } })
  await many(busy)
  for (const offset of [9, 10, 60, 61, 120]) await call('POST', '/api/calendar/time-off', { from: day(offset), to: day(offset), note: 'Away' }).catch(() => {})
}

/** Repeating Todos. */
async function seedRepeats({ day, counts }) {
  const board = (await call('GET', '/api/calendar/series')).boards?.[0]?.value ?? 'general'
  for (const [title, freq] of [['Morning walk', 'daily'], ['Water the plants', 'daily'], ['Weekly review', 'weekly'], ['Tidy the desk', 'weekly']]) {
    await call('POST', '/api/calendar/series', {
      board, template: { title, estimateMin: 20 }, rule: { freq, interval: 1, ...(freq === 'weekly' ? { days: ['fri'] } : {}) }, kind: freq === 'weekly' ? 'must_do' : 'skippable', startsOn: day(-10),
    }).then(() => { counts.series += 1 }).catch(() => {})
  }
}

async function seed() {
  await call('PATCH', '/api/calendar/settings', { enabled: true })
  const { timeZone } = await call('GET', '/api/calendar/settings')
  const day = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() + offset * 86_400_000))
  const weekday = (offset) => ![0, 6].includes(new Date(Date.now() + offset * 86_400_000).getDay())
  const context = { day, weekday, counts: { todos: 0, blocks: 0, busy: 0, series: 0 } }
  await seedTodos(context)
  await seedBusy(context)
  await seedRepeats(context)
  return context.counts
}

/* ── The server ─────────────────────────────────────────────────────────────── */

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]
const iso = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

async function serverTimes() {
  const out = []
  for (const [name, from, to] of [['first page (today-7 to today+32)', -7, 32], ['second page (+33 to +72)', 33, 72], ['last page (+153 to +183)', 153, 183]]) {
    const times = []
    let bytes = 0
    let rows = {}
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now()
      const reply = await fetch(`${baseUrl}/api/calendar?from=${iso(from)}&to=${iso(to)}`, { headers })
      const text = await reply.text()
      times.push(performance.now() - started)
      bytes = text.length
      const body = JSON.parse(text)
      rows = { blocks: body.blocks.length, busy: body.busy.length, deadlines: body.deadlines.length, overdue: body.overdue?.length, previews: body.previews?.length }
    }
    out.push({ name, medianMs: Math.round(median(times)), maxMs: Math.round(Math.max(...times)), kb: Math.round(bytes / 1024), rows })
  }
  return out
}

/* ── The browser ────────────────────────────────────────────────────────────── */

/** CPU seconds the browser's processes have used so far: unlike a frame's length it does not grow because the host is busy. */
async function cpuSeconds(browser) {
  const client = await browser.newBrowserCDPSession()
  const { processInfo } = await client.send('SystemInfo.getProcessInfo')
  await client.detach()
  return processInfo.reduce((sum, process) => sum + process.cpuTime, 0)
}

const SIZES = [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]

async function openAgenda(page, size) {
  await page.goto(`${baseUrl}/calendar`, { waitUntil: 'networkidle' })
  if (size.name === 'phone') {
    await page.getByRole('button', { name: /^View: / }).click()
    await page.getByRole('menuitemradio', { name: 'Agenda', exact: true }).click()
  } else {
    await page.getByRole('radio', { name: 'Agenda', exact: true }).check({ force: true })
  }
  await page.getByTestId('agenda-list').getByTestId(/^agenda-day-/).first().waitFor({ timeout: 30_000 })
}

/** Scrolls by the wheel until the list says where it stops, and says what it cost. */
async function scrollToEnd(page, size, { pause = 0, step = 700 } = {}) {
  const list = page.getByTestId('agenda-list')
  const box = await list.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.evaluate(() => {
    const w = /** @type {PerfWindow} */ (window)
    w.__gaps = []
    w.__tasks = []
    w.__max = 0
    w.__run = true
    let last = 0
    const tick = (t) => {
      if (last) w.__gaps.push(t - last)
      last = t
      if (w.__run) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    new PerformanceObserver((entries) => { for (const entry of entries.getEntries()) w.__tasks.push(entry.duration) }).observe({ entryTypes: ['longtask'] })
  })
  const started = Date.now()
  let wheels = 0
  while (!(await page.getByTestId('agenda-end').isVisible()) && wheels < 2000) {
    await page.mouse.wheel(0, step)
    wheels += 1
    await page.waitForTimeout(pause || 30)
    await page.evaluate(() => { const w = /** @type {PerfWindow} */ (window); w.__max = Math.max(w.__max, document.querySelectorAll('.cal-ag [data-index]').length) })
  }
  const took = Date.now() - started
  await page.waitForTimeout(500)
  const result = await page.evaluate(() => {
    const w = /** @type {PerfWindow} */ (window)
    w.__run = false
    const gaps = [...w.__gaps].sort((a, b) => a - b)
    const at = (p) => gaps[Math.min(gaps.length - 1, Math.floor((p / 100) * gaps.length))]
    const space = /** @type {HTMLElement | null} */ (document.querySelector('.cal-ag__space'))
    return {
      frames: gaps.length, medianMs: Math.round(at(50)), p95Ms: Math.round(at(95)), maxMs: Math.round(gaps[gaps.length - 1]), missed: gaps.filter((gap) => gap > 25).length,
      longTasks: w.__tasks.length, longTaskMs: Math.round(w.__tasks.reduce((sum, ms) => sum + ms, 0)), maxLongTaskMs: Math.round(Math.max(0, ...w.__tasks)),
      mostMountedDays: w.__max, listHeightPx: Math.round(parseFloat(space?.style.height ?? '0')),
    }
  })
  return { size: size.name, wheels, scrollMs: took, ...result }
}

/** The same wheel steps over the hours of Week (Day on a phone), the view that is already there, so the Agenda's frames have something to be read against on a host that is busy. */
async function control(browser, size) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, extraHTTPHeaders: { authorization: headers.authorization } })
  await context.addInitScript(() => { localStorage.setItem('hundredfold-onboarded', 'true') })
  const page = await context.newPage()
  const client = await context.newCDPSession(page)
  await client.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
  await page.goto(`${baseUrl}/calendar`, { waitUntil: 'networkidle' })
  const hours = page.getByTestId('hours-scroll').first()
  await hours.waitFor({ timeout: 30_000 })
  const box = await hours.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.evaluate(() => {
    const w = /** @type {PerfWindow} */ (window)
    w.__gaps = []
    w.__run = true
    let last = 0
    const tick = (t) => { if (last) w.__gaps.push(t - last); last = t; if (w.__run) requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  })
  const cpuBefore = await cpuSeconds(browser)
  for (let step = 0; step < 42; step += 1) {
    await page.mouse.wheel(0, step % 2 === 0 ? 700 : -700)
    await page.waitForTimeout(30)
  }
  await page.waitForTimeout(500)
  const cpuS = Math.round((await cpuSeconds(browser) - cpuBefore) * 10) / 10
  const stats = await page.evaluate(() => {
    const w = /** @type {PerfWindow} */ (window)
    w.__run = false
    const gaps = [...w.__gaps].sort((a, b) => a - b)
    const at = (p) => gaps[Math.min(gaps.length - 1, Math.floor((p / 100) * gaps.length))]
    return { frames: gaps.length, medianMs: Math.round(at(50)), p95Ms: Math.round(at(95)), maxMs: Math.round(gaps[gaps.length - 1]), missed: gaps.filter((gap) => gap > 25).length }
  })
  await context.close()
  return { size: size.name, throttle: THROTTLE, cpuS, ...stats }
}

/** The functions the page spent its time in (self time), for finding what a slow scroll is made of. */
async function report(client, size) {
  const { profile } = await client.send('Profiler.stop')
  const self = new Map()
  const byId = new Map(profile.nodes.map((node) => [node.id, node]))
  const dt = profile.timeDeltas
  profile.samples.forEach((id, index) => {
    const frame = byId.get(id).callFrame
    const key = `${frame.functionName || '(anonymous)'} ${frame.url.split('/').pop()}:${frame.lineNumber}`
    self.set(key, (self.get(key) ?? 0) + (dt[index] ?? 0))
  })
  const total = [...self.values()].reduce((a, b) => a + b, 0)
  console.log(`PROFILE ${size.name}: ${Math.round(total / 1000)}ms sampled`)
  for (const [key, us] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${Math.round(us / 1000)}ms ${key}`)
}

async function measure(browser, size) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, extraHTTPHeaders: { authorization: headers.authorization } })
  await context.addInitScript(() => { localStorage.setItem('hundredfold-onboarded', 'true') })
  const page = await context.newPage()
  const reads = []
  page.on('requestfinished', async (request) => {
    if (!request.url().includes('/api/calendar?')) return
    const timing = request.timing()
    reads.push({ from: new URL(request.url()).searchParams.get('from'), ms: Math.round(timing.responseEnd) })
  })
  const client = await context.newCDPSession(page)
  await client.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
  const profiling = Boolean(process.env.HUNDREDFOLD_PERF_PROFILE)
  if (profiling) { await client.send('Profiler.enable'); await client.send('Profiler.setSamplingInterval', { interval: 500 }); await client.send('Profiler.start') }
  const opened = Date.now()
  await openAgenda(page, size)
  const toFirstDay = Date.now() - opened
  const cpuBefore = await cpuSeconds(browser)
  const result = await scrollToEnd(page, size)
  result.cpuS = Math.round((await cpuSeconds(browser) - cpuBefore) * 10) / 10
  if (profiling) await report(client, size)
  await context.close()
  return { ...result, openMs: toFirstDay, throttle: THROTTLE, pagesRead: [...new Set(reads.map((read) => read.from))].length, readMs: reads.map((read) => read.ms) }
}

async function film(browser, size, theme) {
  const dir = path.join(outDir, `video-${size.name}-${theme}`)
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height }, colorScheme: theme, extraHTTPHeaders: { authorization: headers.authorization }, recordVideo: { dir, size: { width: size.width, height: size.height } },
  })
  await context.addInitScript((t) => { localStorage.setItem('hundredfold-onboarded', 'true'); localStorage.setItem('hundredfold-theme', t) }, theme)
  const page = await context.newPage()
  await openAgenda(page, size)
  await page.waitForTimeout(1200)
  await scrollToEnd(page, size, { pause: 60, step: 260 })
  await page.waitForTimeout(1200)
  const video = page.video()
  await context.close()
  fs.renameSync(await video.path(), path.join(outDir, `agenda-scroll-${size.name}-${theme}.webm`))
  fs.rmSync(dir, { recursive: true, force: true })
}

const counts = await seed()
console.log('SEED', JSON.stringify(counts))
const server = await serverTimes()
for (const row of server) console.log(`SERVER ${row.name}: median ${row.medianMs}ms, max ${row.maxMs}ms, ${row.kb}KB, ${JSON.stringify(row.rows)}`)

/** One size: the Week control, then the Agenda, said in a line each. */
async function sized(browser, size) {
  if (process.env.HUNDREDFOLD_PERF_ONLY === 'desktop' && size.name !== 'desktop') return []
  const base = process.env.HUNDREDFOLD_PERF_NO_CONTROL ? { frames: 0 } : await control(browser, size)
  console.log(`CONTROL ${size.name} (CPU x${THROTTLE}), 42 wheel steps over Week's hours (Day's on a phone): ${base.frames} frames, median ${base.medianMs}ms, p95 ${base.p95Ms}ms, max ${base.maxMs}ms, ${base.missed} missed, ${base.cpuS}s of CPU`)
  const result = await measure(browser, size)
  console.log(`BROWSER ${size.name} (CPU x${THROTTLE}): first day in ${result.openMs}ms, scrolled to the end in ${result.scrollMs}ms over ${result.wheels} wheel steps, ${result.pagesRead} pages read (${result.readMs.join(', ')}ms), ${result.frames} frames, median ${result.medianMs}ms, p95 ${result.p95Ms}ms, max ${result.maxMs}ms, ${result.missed} missed, ${result.cpuS}s of CPU, ${result.longTasks} long tasks (${result.longTaskMs}ms, longest ${result.maxLongTaskMs}ms), at most ${result.mostMountedDays} lines in the page of a list ${result.listHeightPx}px tall`)
  return [{ control: base }, result]
}

/** Both sizes, light and dark. */
async function filmAll(browser) {
  for (const size of SIZES) for (const theme of ['light', 'dark']) await film(browser, size, theme)
}

const browser = await chromium.launch()
const results = []
try {
  for (const size of SIZES) results.push(...(await sized(browser, size)))
  if (!process.env.HUNDREDFOLD_PERF_NO_FILM) await filmAll(browser)
} finally {
  await browser.close()
}
fs.writeFileSync(path.join(outDir, 'agenda-perf.json'), JSON.stringify({ seed: counts, server, browser: results }, null, 2))
