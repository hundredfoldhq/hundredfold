// Opens each scene in scenes.mjs in both themes, photographs it and holds it to rules.mjs.
//
//   node check.mjs <sandbox-home> <base-url> <out-dir> [scene ...]
//
// Writes <out-dir>/<scene>-<theme>-<viewport>.png and report.json, prints what each scene breaks, and exits non-zero
// when any does. A scene named with a trailing * stands for every scene that starts with it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, firefox } from '@playwright/test'
import { operatorHeaders, readWorld } from './client.mjs'
import { BLOCK_SELECTOR, BLOCK_TOUCH_PX, FAILING, inspect, TOUCH_PX } from './rules.mjs'
import { SCENES } from './scenes.mjs'

const [home, baseUrl, outDir, ...only] = process.argv.slice(2)
if (!home || !baseUrl || !outDir) throw new Error('usage: check.mjs <sandbox-home> <base-url> <out-dir> [scene ...]')
const listed = (name, all) => (process.env[name] ? all.filter((entry) => process.env[name].split(',').includes(entry)) : all)
const themes = listed('HUNDREDFOLD_CHECK_THEMES', ['light', 'dark'])
const viewports = listed('HUNDREDFOLD_CHECK_VIEWPORTS', ['desktop', 'phone'])
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }

const named = (scene) => only.some((name) => (name.endsWith('*') ? scene.name.startsWith(name.slice(0, -1)) : scene.name === name))
const scenes = only.length ? SCENES.filter(named) : SCENES
if (scenes.length === 0) throw new Error(`no scene is named ${only.join(', ')}`)
fs.mkdirSync(outDir, { recursive: true })

const world = readWorld(home)
const operator = operatorHeaders(home)
const { host } = new URL(baseUrl)
/** A member is a browser with their session's cookie; the operator one with the gateway's token.
 *  @returns {import('@playwright/test').BrowserContextOptions} */
function credentials(who) {
  if (who === 'operator') return { extraHTTPHeaders: operator }
  const [name, value] = world.people[who].cookie.split(/=(.*)/s)
  return { storageState: { cookies: [{ name, value, domain: host.split(':')[0], path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }], origins: [] } }
}

// What may not show in a picture that goes on a public pull request.
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const PLACES = [home, path.dirname(path.dirname(home)), os.hostname(), operator.authorization.slice(7)].filter((value) => value.length >= 4)
async function leaks(page) {
  const text = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('input, textarea')].map((field) => /** @type {HTMLInputElement} */ (field).value)].join('\n'))
  return [UUID.test(text) && 'an id', PLACES.some((place) => text.includes(place)) && 'a host, path or token'].filter(Boolean)
}

const browser = await (process.env.HUNDREDFOLD_CHECK_BROWSER === 'firefox' ? firefox : chromium).launch()
const report = []

async function openScene(scene, theme, viewport) {
  const phone = viewport === 'phone'
  const context = await browser.newContext({
    viewport: SIZES[viewport], deviceScaleFactor: 2, colorScheme: theme, reducedMotion: 'reduce', serviceWorkers: 'block', timezoneId: 'Europe/London', locale: 'en-GB',
    ...(phone && process.env.HUNDREDFOLD_CHECK_BROWSER !== 'firefox' ? { isMobile: true, hasTouch: true } : {}),
    ...credentials(scene.who ?? 'operator'),
  })
  await context.addInitScript(([name]) => {
    localStorage.setItem('hundredfold-theme', name)
    localStorage.setItem('hundredfold-onboarded', 'true')
  }, [theme])
  return context
}

/** Measured at rest: a sheet on its way in is still see-through. */
async function atRest(page) {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot=dialog-content], [role=dialog]')].every((box) => {
    for (let el = box; el; el = el.parentElement) if (getComputedStyle(el).opacity !== '1') return false
    return true
  }), undefined, { timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(250)
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter((one) => one.effect?.getTiming().iterations !== Infinity).map((one) => one.finished.catch(() => {}))),
    new Promise((resolve) => { setTimeout(resolve, 3000) }),
  ]))
  await page.waitForTimeout(100)
}

const valueFor = (value, context) => (typeof value === 'function' ? value(context) : value)

/** What is checked of a scene that does not say otherwise. */
const CHECKED = { root: 'body', touch: TOUCH_PX, blockTouch: BLOCK_TOUCH_PX, blocks: BLOCK_SELECTOR, ellipsis: [], allowTargets: [], allowContrast: [], floats: [] }

/** Opens the scene, photographs it and adds what it breaks to its entry. */
async function look(page, scene, entry, file) {
  const phone = entry.viewport === 'phone'
  if (scene.setup) await scene.setup(page, { world, phone })
  // A scene whose look depends on the time of day is held at one: today, at that hour in the calendar's zone.
  // Any other is held at the instant the sandbox and the seed are (CALENDAR_CHECK_AT, fake-clock.mjs), so the check gives the same answer at any hour.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(Date.now())
  if (scene.time) await page.clock.setFixedTime(new Date(`${day}T${scene.time}:00Z`))
  else if (process.env.CALENDAR_CHECK_AT) await page.clock.setFixedTime(new Date(process.env.CALENDAR_CHECK_AT))
  await page.goto(baseUrl + valueFor(scene.url, { world, phone }), { waitUntil: 'networkidle' })
  await scene.open(page, { world, phone })
  await atRest(page)
  await page.screenshot({ path: `${file}.png` })
  // A scene whose state has gone looks like any other, and would pass for it.
  if (scene.shows) await page.locator(scene.root ?? 'body').filter({ hasText: scene.shows }).first().waitFor()
  const { root, touch, blockTouch, blocks, ellipsis, allowTargets, allowContrast, floats } = { ...CHECKED, ...scene }
  const found = await inspect(page, { root, touch: phone ? touch : null, blockTouch, blocks, ellipsis, allowTargets, allowContrast, floats })
  for (const [rule, items] of Object.entries(found).filter(([, listed]) => listed.length)) (FAILING.includes(rule) ? entry.broken : entry.toJudge)[rule] = items
  const leaked = await leaks(page)
  if (leaked.length) entry.broken.leaks = leaked
}

function say(entry, label) {
  const broken = Object.entries(entry.broken)
  console.log(`${broken.length ? 'FAIL' : 'ok  '} ${label}`)
  for (const [rule, items] of broken) for (const item of items) console.log(`       ${rule}: ${item}`)
}

async function checkScene(scene, theme, viewport) {
  const label = `${scene.name}-${theme}-${viewport}`
  const context = await openScene(scene, theme, viewport)
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error).split('\n')[0]))
  const entry = { scene: scene.name, title: scene.title, theme, viewport, broken: {}, toJudge: {} }
  const file = path.join(outDir, label)
  try {
    await look(page, scene, entry, file)
  } catch (error) {
    entry.broken.unreachable = [error.message.split('\n').slice(0, 3).join(' ')]
    await page.screenshot({ path: `${file}.failed.png` }).catch(() => {})
  } finally {
    if (errors.length) entry.broken.pageErrors = errors
    await context.close()
  }
  report.push(entry)
  say(entry, label)
}

const viewportsOf = (scene) => viewports.filter((name) => !scene.at || scene.at.includes(name))
const pictures = scenes.flatMap((scene) => viewportsOf(scene).flatMap((viewport) => themes.map((theme) => [scene, theme, viewport])))
try {
  for (const picture of pictures) await checkScene(...picture)
} finally {
  await browser.close()
}
fs.writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
const failed = report.filter((entry) => Object.keys(entry.broken).length > 0)
console.log(`${report.length - failed.length} of ${report.length} passed`)
if (failed.length) process.exitCode = 1
