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
import { FAILING, inspect, TOUCH_PX } from './rules.mjs'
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
/** A member is a browser with their session's cookie; the operator one with the gateway's token. */
function credentials(who) {
  if (who === 'operator') return { extraHTTPHeaders: operator }
  const [name, value] = world.people[who].cookie.split(/=(.*)/s)
  return { storageState: { cookies: [{ name, value, domain: host.split(':')[0], path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }], origins: [] } }
}

// What may not show in a picture that goes on a public pull request.
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const PLACES = [home, path.dirname(path.dirname(home)), os.hostname(), operator.authorization.slice(7)].filter((value) => value.length >= 4)
async function leaks(page) {
  const text = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('input, textarea')].map((field) => field.value)].join('\n'))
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

async function checkScene(scene, theme, viewport) {
  const label = `${scene.name}-${theme}-${viewport}`
  const phone = viewport === 'phone'
  const context = await openScene(scene, theme, viewport)
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error).split('\n')[0]))
  const entry = { scene: scene.name, title: scene.title, theme, viewport, broken: {}, toJudge: {} }
  try {
    if (scene.setup) await scene.setup(page, { world, phone })
    const url = typeof scene.url === 'function' ? scene.url({ world, phone }) : scene.url
    await page.goto(baseUrl + url, { waitUntil: 'networkidle' })
    await scene.open(page, { world, phone })
    await page.evaluate(() => document.fonts.ready)
    // Measured at rest: a sheet on its way in is still see-through.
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
    await page.screenshot({ path: path.join(outDir, `${label}.png`) })
    const found = await page.evaluate(inspect, {
      root: (typeof scene.root === 'function' ? scene.root({ phone }) : scene.root) ?? 'body',
      touch: phone ? scene.touch ?? TOUCH_PX : null, ellipsis: scene.ellipsis ?? [], allowTargets: scene.allowTargets ?? [],
    })
    for (const [rule, items] of Object.entries(found)) if (items.length) (FAILING.includes(rule) ? entry.broken : entry.toJudge)[rule] = items
    const leaked = await leaks(page)
    if (leaked.length) entry.broken.leaks = leaked
  } catch (error) {
    entry.broken.unreachable = [error.message.split('\n').slice(0, 3).join(' ')]
    await page.screenshot({ path: path.join(outDir, `${label}.failed.png`) }).catch(() => {})
  } finally {
    if (errors.length) entry.broken.pageErrors = errors
    if (scene.after) await scene.after({ world }).catch((error) => { entry.broken.after = [error.message] })
    await context.close()
  }
  report.push(entry)
  const broken = Object.entries(entry.broken)
  console.log(`${broken.length ? 'FAIL' : 'ok  '} ${label}`)
  for (const [rule, items] of broken) for (const item of items) console.log(`       ${rule}: ${item}`)
}

try {
  for (const scene of scenes) {
    for (const viewport of viewports.filter((name) => !scene.at || scene.at.includes(name))) {
      for (const theme of themes) await checkScene(scene, theme, viewport)
    }
  }
} finally {
  await browser.close()
}
fs.writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
const failed = report.filter((entry) => Object.keys(entry.broken).length > 0)
console.log(`${report.length - failed.length} of ${report.length} passed`)
if (failed.length) process.exitCode = 1
