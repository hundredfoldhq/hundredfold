// The app looks the same with the notes editor open as without it: every element of each screen below has the
// same computed style before an editor opens, while a page or a canvas is open over the screen, and after it goes.
// Light and dark. Exits non-zero on any difference.
//
//   HUNDREDFOLD_CAPTURE_TOOL=notes-styles.mjs HUNDREDFOLD_CAPTURE_SEED_PAGES=1 \
//     scripts/capture-ui.sh <out-dir> [screen ...]
//
// HUNDREDFOLD_CAPTURE_BROWSER picks firefox (default), chromium or webkit; PW_TEST_CONNECT_WS_ENDPOINT connects to a
// Playwright server instead, where the engine cannot run here. Pictures of each screen with the editor beside it are
// written to <out-dir>. Needs a full `pnpm build` first, as every capture does.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit } from '@playwright/test'
import { SCREENS, THEMES, VIEWPORTS } from './screens.mjs'
import { EDITOR_ROOTS } from '../../packages/web/src/lib/notes-editor/styles/roots.ts'

// Between them: inputs, buttons, menus, tables, code and dialogs.
const DEFAULT_SCREENS = ['chat', 'session-row-menu', 'ask-rename', 'new-todo-dialog', 'settings', 'statistics-cache-write-tables', 'cron']

const [sandboxHome, baseUrl, outDir, ...only] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: notes-styles.mjs <sandbox-home> <base-url> <out-dir> [screen ...]')

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/web')
execFileSync('pnpm', ['exec', 'vite', 'build', '-c', 'vite.notes-editor-overlay.config.ts'], { cwd: web, stdio: 'ignore' })
const built = path.join(web, 'out-notes-editor-overlay')

const { token } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'gateway.json'), 'utf8'))
const fixtures = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))
const names = only.length ? only : DEFAULT_SCREENS
const screens = names.map((name) => {
  const found = SCREENS.find((screen) => screen.name === name)
  if (!found) throw new Error(`no such screen: ${name}`)
  return found
})
fs.mkdirSync(outDir, { recursive: true })

const engine = process.env.HUNDREDFOLD_CAPTURE_BROWSER ?? 'firefox'
const type = { chromium, firefox, webkit }[engine]
const endpoint = process.env.PW_TEST_CONNECT_WS_ENDPOINT
const browser = endpoint ? await type.connect(endpoint) : await type.launch()
console.log(`${engine} ${browser.version()}`)

/** Every element of the app, and its pseudo-elements that draw, with each property the browser computes. */
function computedStyles(roots) {
  const where = (element) => {
    const steps = []
    for (let at = element; at.parentElement; at = at.parentElement) steps.push(`${at.localName}:${[...at.parentElement.children].indexOf(at) + 1}`)
    return steps.reverse().join('>') || element.localName
  }
  const read = (style) => Object.fromEntries([...style].sort().map((name) => [name, style.getPropertyValue(name)]))
  const found = {}
  for (const element of [document.documentElement, ...document.querySelectorAll('body, body *')]) {
    if (element.matches('script, style, link') || element.closest('#notes-editor-overlay') || element.closest(roots)) continue
    const styles = { '': read(getComputedStyle(element)) }
    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(element, pseudo)
      if (style.content !== 'none' && style.content !== 'normal') styles[pseudo] = read(style)
    }
    if (element.matches('input, textarea')) styles['::placeholder'] = read(getComputedStyle(element, '::placeholder'))
    const at = `${where(element)} ${element.localName}${typeof element.className === 'string' && element.className ? `.${element.className.trim().split(/\s+/)[0]}` : ''}`
    found[at] = styles
  }
  return found
}

/** What differs between two readings, one line for each element and property. */
function differences(before, after) {
  const lines = []
  for (const at of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!before[at] || !after[at]) {
      lines.push(`${before[at] ? 'gone' : 'new'}: ${at}`)
      continue
    }
    for (const part of new Set([...Object.keys(before[at]), ...Object.keys(after[at])])) {
      const [was, is] = [before[at][part] ?? {}, after[at][part] ?? {}]
      for (const name of new Set([...Object.keys(was), ...Object.keys(is)])) {
        if (was[name] !== is[name]) lines.push(`${at}${part} { ${name}: ${was[name]} -> ${is[name]} }`)
      }
    }
  }
  return lines
}

const roots = EDITOR_ROOTS.join(', ')
const failures = []

/**
 * Animations are held at their start, so that two readings are of one moment. A transition is taken to its end,
 * since held at its start it would still show the style it leaves.
 */
const hold = (page) =>
  page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSTransition) animation.finish()
      else {
        animation.pause()
        // One driven by scrolling has no time to set, and stands where the scroll is.
        if (animation.timeline instanceof DocumentTimeline) animation.currentTime = 0
      }
    }
  })
/**
 * Lays the whole page out again, by making it a pixel narrower and then as it was. WebKit can keep a box a few pixels
 * short of where a fresh layout puts it until something else moves it, which would be read as the editor's doing.
 */
const layOutAgain = (page) =>
  page.evaluate(async () => {
    const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const root = document.documentElement
    const was = root.style.width
    root.style.width = `${root.clientWidth - 1}px`
    await frame()
    root.style.width = was
    await frame()
  })
const reading = async (page) => {
  await layOutAgain(page)
  await hold(page)
  return page.evaluate(computedStyles, roots)
}

function report(label, found) {
  if (found.length === 0) return
  failures.push(`${label}: ${found.length}`)
  console.log(`${label}: ${found.length} differences`)
  for (const line of found.slice(0, 12)) console.log(`  ${line.length > 400 ? `…${line.slice(-400)}` : line}`)
}

async function compare(screen, theme, viewport) {
  const label = `${screen.name}-${theme}`
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: theme,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  })
  await context.addInitScript(([chosen]) => {
    localStorage.setItem('hundredfold-theme', chosen)
    localStorage.setItem('hundredfold-onboarded', 'true')
  }, [theme])
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && message.text().includes('notes editor') && errors.push(message.text()))
  try {
    if (screen.setup) await screen.setup(page)
    await page.route('**/__notes-editor/**', (route) => {
      const file = path.join(built, new URL(route.request().url()).pathname.replace('/__notes-editor/', ''))
      return route.fulfill({ path: file })
    })
    await page.goto(baseUrl + screen.url(fixtures), { waitUntil: screen.waitUntil ?? 'networkidle' })
    const ready = screen.readyLocator ? screen.readyLocator(page) : page.getByText(screen.ready, { exact: false }).locator('visible=true').first()
    await ready.waitFor({ timeout: 15_000 })
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(400)
    if (screen.prepare) await screen.prepare(page)
    await page.addScriptTag({ url: '/__notes-editor/overlay.js', type: 'module' })
    await page.waitForFunction(() => window.notesOverlay !== undefined)
    await page.waitForLoadState('networkidle')
    // Off whatever was last clicked, which the editor would cover, and so take the pointer's tint from.
    await page.mouse.move(1, viewport.height - 1)
    // The first reading is taken once the screen has stopped changing by itself: two in a row that agree.
    let without = await reading(page)
    for (let tries = 0; ; tries++) {
      await page.waitForTimeout(500)
      const next = await reading(page)
      const changing = differences(without, next)
      without = next
      if (changing.length === 0) break
      if (tries === 20) throw new Error(`the screen never stops changing: ${changing[0]}`)
    }
    const open = async (mode) => {
      await page.evaluate((mode) => window.notesOverlay.open(mode), mode)
      await page.locator(mode === 'page' ? '#notes-editor-overlay affine-table' : '#notes-editor-overlay affine-frame-title').first().waitFor()
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(600)
    }
    const close = () => page.evaluate(() => window.notesOverlay.close())
    for (const mode of ['page', 'canvas']) {
      await open(mode)
      report(`${label}, ${mode} open`, differences(without, await reading(page)))
      if (mode === 'page') await page.screenshot({ path: path.join(outDir, `${label}-beside.png`) })
      await close()
    }
    report(`${label}, editor gone`, differences(without, await reading(page)))

    // The check must be able to fail: the same reading with one bare rule let onto the page with the editor's.
    await open('page')
    await page.evaluate(() => window.notesOverlay.letThrough('input, button { border: 3px solid red }'))
    const seen = differences(without, await reading(page)).length
    if (seen === 0) failures.push(`${label}: a bare rule let through was not noticed`)
    else console.log(`${label}: the same with a bare rule let through: ${seen} differences, as it should`)
    if (errors.length) failures.push(`${label}: ${errors[0]}`)
  } catch (error) {
    failures.push(`${label}: ${error.message.split('\n')[0]}`)
    await page.screenshot({ path: path.join(outDir, `${label}.failed.png`) }).catch(() => {})
  } finally {
    await context.close()
  }
}

for (const screen of screens) {
  for (const theme of THEMES) await compare(screen, theme, VIEWPORTS[0])
}
await browser.close()

if (failures.length) {
  console.error(`notes-styles: ${failures.length} failed\n  ${failures.join('\n  ')}`)
  process.exit(1)
}
console.log(`notes-styles: ${screens.length} screens, light and dark, look the same with an editor open`)
