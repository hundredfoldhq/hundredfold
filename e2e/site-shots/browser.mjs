// The browser the shots are taken in: Chromium at twice the pixels, on the company's clock, signed in, on one theme.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { operatorHeaders } from '../ui-capture/calendar/client.mjs'
import { moveClock, offsetIn } from './machine.mjs'

/** `compact` is the headline for a page that shows it small: the same screen in a smaller window, so its text is larger. */
export const SIZES = { desktop: { width: 1440, height: 900 }, compact: { width: 1120, height: 700 }, phone: { width: 390, height: 844 } }

export const factsOf = (home) => JSON.parse(fs.readFileSync(path.join(home, 'site-shots.json'), 'utf8'))

/** @param {string[]} [extraArgs] */
export const launch = (extraArgs = []) => chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', ...extraArgs] })

/** A page of its own. `storage` is what the browser remembers of the workspace: its panes, its sidebar. */
export async function openPage(browser, { home, baseUrl, theme, size = 'desktop', storage = {}, motion = 'reduce' }) {
  const context = await browser.newContext({
    viewport: SIZES[size],
    deviceScaleFactor: 2,
    ...(size === 'phone' ? { isMobile: true, hasTouch: true } : {}),
    colorScheme: theme,
    reducedMotion: motion,
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    permissions: ['microphone'],
    serviceWorkers: 'block',
    extraHTTPHeaders: operatorHeaders(home),
  })
  await context.addInitScript({ content: `(${moveClock.toString()})(${offsetIn(String(process.env.DEMO_CLOCK_FILE))})` })
  await context.addInitScript((kept) => {
    if (sessionStorage.getItem('site-shots')) return
    sessionStorage.setItem('site-shots', '1')
    for (const [key, value] of Object.entries(kept)) localStorage.setItem(key, value)
  }, { 'hundredfold-theme': theme, 'hundredfold-onboarded': 'true', ...storage })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  return { context, page, errors, baseUrl }
}

/** The workspace's panes, as it keeps them in the browser. */
export const layout = (root, focusHistory) => ({
  'hundredfold-chat-split-layout': JSON.stringify({ version: 2, auto: false, focusedGroupId: 'g1', focusHistory, pinned: [], nextId: 9, tabState: {}, root }),
})

/** Panes side by side, equally wide, each a list of tabs with the first in front. */
export function panes(groups) {
  const children = groups.map((tabs, i) => ({ type: 'group', id: `g${i + 1}`, tabs, activeTab: tabs[0] }))
  const sizes = groups.map(() => 1 / groups.length)
  return layout(children.length === 1 ? children[0] : { type: 'split', id: 's1', direction: 'row', sizes, children }, groups.map(([tab]) => tab))
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

/** Anything on the page that would say where it was taken: this machine, its folders or user, the token, an internal id. */
async function giveaways(page, home) {
  const text = await page.evaluate(() => [
    document.body.innerText,
    ...[...document.querySelectorAll('input, textarea')].map((field) => /** @type {HTMLInputElement} */ (field).value),
  ].join('\n'))
  const { token } = JSON.parse(fs.readFileSync(path.join(home, 'gateway.json'), 'utf8'))
  const places = [os.hostname(), os.userInfo().username, os.userInfo().homedir, path.dirname(path.dirname(home)), token, '127.0.0.1', 'localhost']
  return [...places.filter((place) => place.length > 2 && text.toLowerCase().includes(place.toLowerCase())), ...(UUID.test(text) ? ['an internal id'] : [])]
}

/** One element's box, cut off a little below another inside it. */
async function through(page, [whole, last]) {
  const [box, end] = await Promise.all([whole, last].map(async (selector) => /** @type {{ x: number, y: number, width: number, height: number }} */ (await page.locator(selector).boundingBox())))
  return { ...box, height: end.y + end.height + 8 - box.y }
}

/** Takes the picture, unless the page threw or shows something it should not.
 *  @param {{ page: import('@playwright/test').Page, errors: string[] }} opened
 *  @param {{ home: string, out: string, name: string, part?: [string, string] }} shot */
export async function photograph({ page, errors }, { home, out, name, part }) {
  await page.evaluate(() => document.fonts.ready)
  if (errors.length) throw new Error(`${name}: the page threw ${errors[0]}`)
  const found = await giveaways(page, home)
  if (found.length) throw new Error(`${name} would show ${found.length} thing(s) it should not: ${found.map((word) => (word.length > 24 ? 'a token or path' : word)).join(', ')}`)
  await page.screenshot({ path: path.join(out, `${name}.png`) })
  // A detail of the same picture, for a page that has no room for the whole of it.
  if (part) await page.screenshot({ path: path.join(out, `${name}-detail.png`), clip: await through(page, part) })
  console.log(`took ${name}`)
}
