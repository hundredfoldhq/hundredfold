// Records the tab system at work (spec 014, US2) as one short video, for the pull request:
//
//   node tabs-video.mjs <sandbox-home> <base-url> <out-dir>
//
// Two chats side by side; every rail destination visited in turn (Settings included), each opening as a tab
// beside the first chat while the second pane stays as it was; a reload that brings the same layout back; then
// Back and Forward through the tabs. A caption at the top names each step. It checks what it shows as it goes and
// exits non-zero when a check fails, so the video is evidence and not only a film. Writes <out-dir>/tabs-us2.webm,
// at most a minute long. Run it through scripts/capture-ui.sh with HUNDREDFOLD_CAPTURE_TOOL=tabs-video.mjs,
// HUNDREDFOLD_CAPTURE_BROWSER=chromium and HUNDREDFOLD_CAPTURE_SEED_PAGES=1 (which puts Notes on the rail).
import fs from 'node:fs'
import path from 'node:path'
import { chromium, firefox } from '@playwright/test'
import { authHeaders } from './sandbox-auth.mjs'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: tabs-video.mjs <sandbox-home> <base-url> <out-dir>')
fs.mkdirSync(outDir, { recursive: true })
const fixtures = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))
const a = fixtures.chatSession
const b = fixtures.delegationSession
if (!a || !b) throw new Error('the sandbox has no two seeded chats')

const LAYOUT_KEY = 'hundredfold-chat-split-layout'
const VIEWPORT = { width: 1440, height: 900 }
const DWELL = Number(process.env.HUNDREDFOLD_VIDEO_DWELL_MS ?? 1300)
/** The rail's destinations, as it labels them, and the tab each opens. */
const RAIL = [
  ['Todos', 'todos:'], ['Organization', 'app:org'], ['Cron', 'app:cron'], ['Engines', 'app:limits'],
  ['Auto-Dispatch', 'app:auto-dispatch'], ['Hooks', 'app:hooks'], ['Activity', 'app:logs'], ['Skills', 'app:skills'],
  ['Notes', 'app:notes'], ['Settings', 'app:settings'],
]

// Chromium unless told otherwise: Playwright's Firefox reload makes a new history entry (a real reload does not),
// so Back straight after it would show the same page again. Run with HUNDREDFOLD_CAPTURE_BROWSER=chromium, which
// also has capture-ui.sh hide /dev/dri from it.
const browser = await (process.env.HUNDREDFOLD_CAPTURE_BROWSER === 'firefox' ? firefox : chromium).launch()
const videoDir = fs.mkdtempSync(path.join(outDir, '.video-'))
const context = await browser.newContext({
  viewport: VIEWPORT,
  colorScheme: 'light',
  extraHTTPHeaders: authHeaders(sandboxHome),
  recordVideo: { dir: videoDir, size: VIEWPORT },
})
await context.addInitScript(({ key, a, b }) => {
  if (sessionStorage.getItem('tabs-video-seeded')) return
  sessionStorage.setItem('tabs-video-seeded', '1')
  localStorage.setItem('hundredfold-onboarded', 'true')
  localStorage.setItem('hundredfold-theme', 'light')
  localStorage.setItem('hundredfold-chat-list-open', 'true')
  localStorage.removeItem('hundredfold-chat-working-set')
  localStorage.setItem(key, JSON.stringify({
    version: 2, auto: false, focusedGroupId: 'g1', focusHistory: [b, a], pinned: [], nextId: 3, tabState: {},
    root: {
      type: 'split', id: 's1', direction: 'row', sizes: [0.5, 0.5],
      children: [{ type: 'group', id: 'g1', tabs: [a], activeTab: a }, { type: 'group', id: 'g2', tabs: [b], activeTab: b }],
    },
  }))
}, { key: LAYOUT_KEY, a, b })

const page = await context.newPage()
const errors = []
page.on('pageerror', (err) => errors.push(String(err)))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}
const pause = (ms = DWELL) => page.waitForTimeout(ms)
const address = () => page.evaluate(() => `${location.pathname}${location.search}`)
const groups = () => page.evaluate((key) => {
  const walk = (node) => (!node ? [] : node.type === 'group' ? [node] : (node.children ?? []).flatMap(walk))
  const layout = JSON.parse(localStorage.getItem(key) ?? 'null')
  return walk(layout?.root).map((group) => ({ id: group.id, tabs: group.tabs, activeTab: group.activeTab }))
}, LAYOUT_KEY)
const poll = async (read, want, what) => {
  const until = Date.now() + 10_000
  let last
  while (Date.now() < until) {
    last = await read()
    if (JSON.stringify(last) === JSON.stringify(want)) return
    await page.waitForTimeout(100)
  }
  throw new Error(`${what}: ${JSON.stringify(last)}, wanted ${JSON.stringify(want)}`)
}

/** A caption over the top of the page, so the video says what each step shows. It takes no pointer. */
async function caption(text) {
  await page.evaluate((words) => {
    let el = document.getElementById('tabs-video-caption')
    if (!el) {
      el = document.createElement('div')
      el.id = 'tabs-video-caption'
      el.setAttribute('aria-hidden', 'true')
      Object.assign(el.style, {
        position: 'fixed', left: '50%', bottom: '24px', transform: 'translateX(-50%)', zIndex: '2147483647',
        pointerEvents: 'none', padding: '8px 14px', borderRadius: '12px', font: '600 15px/1.3 Inter, system-ui, sans-serif',
        background: 'rgba(20, 20, 24, 0.86)', color: '#fff', boxShadow: '0 6px 24px rgba(0,0,0,.25)',
      })
      document.body.appendChild(el)
    }
    el.textContent = words
  }, text)
}

let failed = null
let step = 'opening the two chats'
const started = Date.now()
try {
  await page.goto(`${baseUrl}/?session=${a}`, { waitUntil: 'networkidle' })
  await page.locator(`[data-chat-pane-session="${a}"]`).waitFor({ timeout: 15_000 })
  await page.locator(`[data-chat-pane-session="${b}"]`).waitFor({ timeout: 15_000 })
  await caption('Two chats, side by side')
  await pause(2200)

  const opened = []
  for (const [label, tab] of RAIL) {
    step = `the rail's ${label}`
    await caption(`Rail: ${label}. It opens as a tab; the other pane stays as it was`)
    await page.locator('nav[aria-label="Primary"]').getByRole('link', { name: label, exact: true }).click()
    opened.push(tab)
    await poll(async () => (await groups()).find((group) => group.id === 'g1')?.activeTab, tab, `${label} is not the tab in front`)
    const now = await groups()
    assert(JSON.stringify(now.find((group) => group.id === 'g2')) === JSON.stringify({ id: 'g2', tabs: [b], activeTab: b }), `the second pane moved: ${JSON.stringify(now)}`)
    const first = now.find((group) => group.id === 'g1')
    assert(JSON.stringify([...first.tabs].sort()) === JSON.stringify([a, ...opened].sort()), `the first pane's tabs: ${JSON.stringify(first.tabs)}`)
    await pause()
  }

  step = 'the reload'
  const before = await groups()
  await caption('Reload: the same tabs come back, in the same panes')
  await pause(900)
  await page.reload({ waitUntil: 'networkidle' })
  await caption('Reload: the same tabs come back, in the same panes')
  await poll(groups, before, 'the layout after a reload')
  await page.locator(`[data-chat-pane-session="${b}"]`).waitFor({ timeout: 15_000 })
  await pause(2200)

  step = 'Back and Forward'
  await caption('Back: the tab before comes to the front')
  const settings = await address()
  await page.goBack()
  await poll(async () => (await groups()).find((group) => group.id === 'g1')?.activeTab, 'app:notes', 'Back did not bring Notes to the front')
  await pause()
  await page.goBack()
  await poll(async () => (await groups()).find((group) => group.id === 'g1')?.activeTab, 'app:skills', 'Back did not bring Skills to the front')
  await pause()
  await caption('Forward: and on again')
  await page.goForward()
  await page.goForward()
  await poll(address, settings, 'Forward did not return to Settings')
  await poll(async () => (await groups()).find((group) => group.id === 'g1')?.activeTab, 'app:settings', 'Forward did not bring Settings back')
  await poll(groups, before, 'the tabs after Back and Forward')
  await caption('Every tab still open, in both panes')
  await pause(2000)
  assert(errors.length === 0, `page errors: ${errors[0]}`)
} catch (err) {
  failed = err
  await page.screenshot({ path: path.join(outDir, 'tabs-video-failed.png') }).catch(() => {})
} finally {
  const video = page.video()
  await context.close()
  await browser.close()
  const recorded = video ? await video.path() : null
  if (recorded) fs.renameSync(recorded, path.join(outDir, 'tabs-us2.webm'))
  fs.rmSync(videoDir, { recursive: true, force: true })
}
const seconds = Math.round((Date.now() - started) / 1000)
if (failed) {
  console.log(`FAIL  at ${step}: ${String(failed.message).split('\n')[0]}`)
  process.exit(1)
}
console.log(`ok    tabs-us2.webm, about ${seconds}s`)
if (seconds > 60) {
  console.log('FAIL  the video runs past a minute: lower HUNDREDFOLD_VIDEO_DWELL_MS')
  process.exit(1)
}
