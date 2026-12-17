// Holds the drawn calendar to the rules of its look that need a page to be drawn (docs/design/hero-theme/CALENDAR-LOOK.md),
// and times how long it takes to appear. The rules a stylesheet can be held to are in the web package's look-rules.test.ts.
//
//   HUNDREDFOLD_CAPTURE_TOOL=calendar-look/measure.mjs HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 scripts/capture-ui.sh <out-dir>
//
// Prints a line for each, writes <out-dir>/measure.json, and exits 1 when a rule is broken. With HUNDREDFOLD_MEASURE=times it
// only takes the times, which is all a build from before the look can be asked.
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { answering, openSection, openTab, scrollTo } from '../screens-calendar-look.mjs'
import { FULL, MOVED, OVER, SHORT } from './wire.mjs'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!outDir) throw new Error('usage: measure.mjs <sandbox-home> <base-url> <out-dir>')
const { token } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'gateway.json'), 'utf8'))
const fixtures = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))
const browser = await chromium.launch()
const results = []
const say = (rule, ok, line) => {
  results.push({ rule, ok, line })
  console.log(`${ok ? '  ' : '! '}${rule}: ${line}`)
}

/** @param {{ theme?: 'light' | 'dark', width?: number, height?: number, data?: object, slow?: number, touch?: boolean }} how */
async function withPage({ theme = 'light', width = 1440, height = 900, data, slow, touch = false }, work) {
  const context = await browser.newContext({
    viewport: { width, height }, colorScheme: theme, reducedMotion: 'reduce', serviceWorkers: 'block', hasTouch: touch, extraHTTPHeaders: { authorization: `Bearer ${token}` },
  })
  await context.addInitScript((name) => { localStorage.setItem('hundredfold-theme', name); localStorage.setItem('hundredfold-onboarded', 'true') }, theme)
  const page = await context.newPage()
  await answering({ data, slow })(page)
  try {
    return await work(page, context)
  } finally {
    await context.close()
  }
}
const openChat = async (page) => {
  await page.goto(`${baseUrl}/?session=${fixtures.chatSession}`, { waitUntil: 'networkidle' })
  await page.getByText('Add a step for the changelog').first().waitFor()
}
const topOf = (place) => place.getByTestId('hours-scroll').evaluate((el) => Math.round(el.getBoundingClientRect().top))

/* ── How long until it is there (point 17) ───────────────────────────────────── */

const RUNS = 5
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]

/** From the press on Calendar in the rail to the hours, and to the first block: every read takes 600ms and the scripts come
 *  over a slow line, with nothing of the calendar fetched before. */
async function timeOpening() {
  const taken = { frame: [], block: [] }
  for (let run = 0; run < RUNS; run += 1) {
    await withPage({ slow: 600 }, async (page, context) => {
      await openChat(page)
      const line = await context.newCDPSession(page)
      await line.send('Network.enable')
      await line.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 400 * 1024, uploadThroughput: 200 * 1024 })
      const seen = await page.evaluate(() => new Promise((resolve) => {
        const times = { frame: 0, block: 0 }
        const rail = /** @type {HTMLButtonElement[]} */ ([...document.querySelectorAll('nav[aria-label="Primary"] button')])
        const button = rail.find((el) => el.getAttribute('aria-label') === 'Calendar' || el.textContent.includes('Calendar'))
        const start = performance.now()
        const look = () => {
          const side = document.querySelector('[data-calendar-sidebar]')
          const now = performance.now() - start
          if (side && !times.frame && side.textContent.includes('12:00')) times.frame = now
          if (side && !times.block && [...side.querySelectorAll('button')].some((el) => el.getAttribute('aria-label')?.startsWith('Write the onboarding guide'))) times.block = now
          if ((times.frame && times.block) || now > 20_000) resolve(times)
          else requestAnimationFrame(look)
        }
        button.click()
        requestAnimationFrame(look)
      }))
      taken.frame.push(seen.frame)
      taken.block.push(seen.block)
    })
  }
  for (const [what, list] of Object.entries(taken)) say(`Point 17, to the ${what === 'frame' ? 'hours' : 'first block'}`, true, `${Math.round(median(list))}ms (median of ${RUNS}: ${list.map(Math.round).join(', ')})`)
}

/* ── The rules ───────────────────────────────────────────────────────────────── */

async function ruleOne() {
  await withPage({}, async (page) => {
    await openChat(page)
    const tab = await openTab(page)
    const side = page.getByRole('complementary', { name: 'Calendar' })
    const [tabTop, sideTop] = [await topOf(tab), await topOf(side)]
    say('Rule 1, hours within 200px of the top', tabTop <= 200 && sideTop <= 200, `tab ${tabTop}px, sidebar ${sideTop}px, at 1440 by 900 with two rows of Due and one of Any time`)
  })
  await withPage({ width: 390, height: 844, touch: true }, async (page) => {
    await page.goto(`${baseUrl}/calendar`, { waitUntil: 'networkidle' })
    const top = await page.getByTestId('hours-scroll').evaluate((el) => Math.round(el.getBoundingClientRect().top))
    say('Rule 1, on a phone', top <= 200, `${top}px at 390 by 844, with the same rows`)
    const edge = await page.locator('.cal-strip__l').evaluateAll((labels) => Math.min(...labels.map((label) => { const range = document.createRange(); range.selectNodeContents(label); return range.getBoundingClientRect().left })))
    say('Words clear of the edge of a phone', edge >= 8, `the nearest is ${edge.toFixed(1)}px in`)
    // Off the edge of what scrolls, where a card's reach is cut with the card.
    await scrollTo(page, 8)
    const small = await page.evaluate(() => [...document.querySelectorAll('[data-testid="calendar-page"] button')].filter((el) => {
      const box = el.getBoundingClientRect()
      // It may answer further out than it is drawn, so what counts is where a press lands.
      const lands = (y) => { const hit = document.elementFromPoint(box.left + box.width / 2, y); return el.contains(hit) || (el.matches('.cal-ev') && hit === el.parentElement) }
      const reach = Array.from({ length: 100 }, (_, step) => box.top + box.height / 2 - 49.5 + step).filter(lands).length
      // A card between two others has only its own height: what can be seen of them is theirs (the check after this one).
      const card = (y) => document.elementFromPoint(box.left + box.width / 2, y)?.closest('.cal-ev')
      if (el.matches('.cal-ev') && card(box.top - 4) && card(box.bottom + 4)) return false
      return box.width > 0 && box.height < 43.5 && lands(box.top + box.height / 2) && reach < 43
    }).map((el) => `${el.getAttribute('aria-label') ?? el.textContent} (${Math.round(el.getBoundingClientRect().height)}px)`))
    say('44px targets on a phone', small.length === 0, small.length ? small.join('; ') : 'every button of the day, but for a short block with another right above and right below it')
  })
}

/** With other tabs open a phone keeps their strip over the calendar, and only the page's bar goes. */
async function phoneWithTabs() {
  await withPage({ width: 390, height: 844, touch: true }, async (page) => {
    await openChat(page)
    await page.goto(`${baseUrl}/calendar`, { waitUntil: 'networkidle' })
    const tabs = await page.locator('[data-mobile-session-tab]').count()
    const bar = await page.locator('[data-chat-mobile-header] [aria-label="New chat"]').count()
    const top = await page.getByTestId('hours-scroll').evaluate((el) => Math.round(el.getBoundingClientRect().top))
    say('Rule 1, on a phone with other tabs open', top <= 200 && tabs === 2 && bar === 0, `${top}px under a strip of ${tabs} tabs, with ${bar} page bars`)
  })
}

/** A press on any part of a card that can be seen is that card's: over a phone's whole day, every 4px, its corners aside. */
function taps(root) {
  const corner = 8
  const scroller = root.querySelector('[data-testid="hours-scroll"]')
  const within = (card, x, y) => { const box = card.getBoundingClientRect(); return x > box.left - 1 && x < box.right + 1 && y > box.top - 1 && y < box.bottom + 1 }
  const steps = (from, to) => Array.from({ length: Math.max(0, Math.ceil((to - from) / 4)) }, (_, step) => from + step * 4)
  const pointsOf = (card, view) => {
    const box = card.getBoundingClientRect()
    const rounded = (x, y) => Math.min(x - box.left, box.right - x) < corner && Math.min(y - box.top, box.bottom - y) < corner
    return steps(Math.max(box.top, view.top) + 2, Math.min(box.bottom, view.bottom) - 2).flatMap((y) => steps(box.left + 2, box.right - 2).map((x) => [x, y])).filter(([x, y]) => !rounded(x, y))
  }
  const [cards, stolen] = [new Set(), new Set()]
  let points = 0
  const press = (card, x, y) => {
    const hit = document.elementFromPoint(x, y)
    const owner = hit?.closest('.cal-ev')
    points += 1
    // What is drawn there is a card, so the press has to land on one that is drawn there, and not on the reach of another.
    if (owner && within(owner, x, y)) cards.add(owner.getAttribute('aria-label'))
    else stolen.add(`${card.getAttribute('aria-label')} by ${(hit?.closest('[data-cal-item]') ?? hit)?.getAttribute('data-testid')}`)
  }
  for (let at = 0; at < scroller.scrollHeight; at += scroller.clientHeight) {
    scroller.scrollTop = at
    const view = scroller.getBoundingClientRect()
    scroller.querySelectorAll('.cal-ev').forEach((card) => pointsOf(card, view).forEach(([x, y]) => press(card, x, y)))
  }
  return { points, cards: cards.size, stolen: [...stolen] }
}

async function stacked(what, data) {
  await withPage({ width: 390, height: 844, touch: true, data }, async (page) => {
    await page.goto(`${baseUrl}/calendar`, { waitUntil: 'networkidle' })
    const days = page.getByRole('group', { name: 'Day' }).getByRole('button')
    const found = { points: 0, cards: 0, stolen: [] }
    for (let day = 0; day < 7; day += 1) {
      await days.nth(day).click()
      await page.waitForTimeout(300)
      const { points, cards: reached, stolen } = await page.getByTestId('calendar-page').evaluate(taps)
      found.points += points
      found.cards += reached
      found.stolen.push(...stolen)
    }
    say(`A tap on any part of a card opens it, ${what}`, found.stolen.length === 0 && found.cards > 20, found.stolen.join('; ') || `${found.points} points on ${found.cards} cards of a phone's seven days`)
  })
}

/* Each of these runs in the page, over the drawn week. */

function ground(root) {
  const clear = (value) => value === 'rgba(0, 0, 0, 0)'
  const surface = getComputedStyle(root.querySelector('.cal-page')).backgroundColor
  const holders = []
  for (let el = root.querySelector('[data-cal-column]'); el && el !== root; el = el.parentElement) {
    const { backgroundColor, borderRadius } = getComputedStyle(el)
    if ((!clear(backgroundColor) && backgroundColor !== surface) || parseFloat(borderRadius)) holders.push(`${el.className} ${backgroundColor} ${borderRadius}`)
  }
  const accent = getComputedStyle(root.querySelector('.cal-bt--main')).backgroundColor
  const filled = [...root.querySelectorAll('*')].filter((el) => el.getClientRects().length && getComputedStyle(el).backgroundColor === accent).map((el) => el.textContent)
  // The line takes no pointer, so it is let take one while it is asked what is on top where it meets a card.
  const now = root.querySelector('.cal-now')
  now.style.pointerEvents = 'auto'
  const line = now.getBoundingClientRect()
  const boxes = [...now.parentElement.querySelectorAll('.cal-ev')].map((card) => card.getBoundingClientRect()).filter((box) => line.top > box.top && line.top < box.bottom)
  const crossed = boxes.filter((box) => document.elementFromPoint(box.left + box.width / 2, line.top + 0.5) === now).length
  now.style.pointerEvents = ''
  return { holders, filled, crossed, met: boxes.length }
}

function cards(root) {
  const work = [...root.querySelectorAll('.cal-ev[data-tone="work"]')]
  const hourTall = [...root.querySelectorAll('.cal-slot')].filter((slot) => {
    const box = slot.getBoundingClientRect()
    const title = slot.querySelector('.cal-ev__t')
    return title && box.width >= 112 && box.height >= 53 && title.textContent.trim().split(/\s+/).length <= 4
  })
  return {
    work: work.length,
    bordered: work.filter((el) => parseFloat(getComputedStyle(el).borderTopWidth) > 0 || getComputedStyle(el).boxShadow.includes('inset')).length,
    unnamed: work.filter((el) => !el.dataset.board || !el.getAttribute('aria-label').includes(el.dataset.board)).length,
    icons: [...root.querySelectorAll('.cal-ev')].filter((card) => card.querySelectorAll('svg').length > 1).length,
    hourTall: hourTall.length,
    cut: hourTall.filter((slot) => { const title = slot.querySelector('.cal-ev__t'); return title.scrollHeight > title.clientHeight + 1 }).map((slot) => slot.textContent),
  }
}

function words(root) {
  const sizes = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent.trim() && node.parentElement.getClientRects().length) sizes.push(parseFloat(getComputedStyle(node.parentElement).fontSize))
  }
  const heavier = [...root.querySelectorAll('.cal-ev')].filter((card) => {
    const [title, time] = [card.querySelector('.cal-ev__t, .cal-ev__one'), card.querySelector('.cal-ev__meta, em')].map((el) => el && getComputedStyle(el))
    return title && time && (parseFloat(time.fontSize) > parseFloat(title.fontSize) || Number(time.fontWeight) > Number(title.fontWeight))
  }).length
  return { smallest: Math.min(...sizes), heavier }
}

/** Of two cards that share a piece of the day, the later lies over the earlier, so its title can be read. */
function dealt(root) {
  const scroller = root.querySelector('[data-testid="hours-scroll"]')
  const under = []
  let pairs = 0
  for (const column of root.querySelectorAll('[data-cal-column]')) {
    const slots = [...column.querySelectorAll('.cal-slot:not([data-ground])')]
    slots.forEach((slot, index) => slots.slice(index + 1).forEach((later) => {
      later.scrollIntoView({ block: 'center' })
      const [one, two] = [slot, later].map((el) => el.getBoundingClientRect())
      const [left, right, top, bottom] = [Math.max(one.left, two.left), Math.min(one.right, two.right), Math.max(one.top, two.top), Math.min(one.bottom, two.bottom)]
      if (right - left < 4 || bottom - top < 4) return
      pairs += 1
      if (slot.contains(document.elementFromPoint((left + right) / 2, top + 2))) under.push(`${later.textContent} is under ${slot.textContent}`)
    }))
  }
  scroller.scrollTop = 0
  return { pairs, under }
}

/** What a card says of its times is there whole or not at all, and no word of a title is broken in the middle. */
function whole(root) {
  const cutIn = (meta) => {
    const line = meta.getBoundingClientRect()
    const isCut = (box) => box.top < line.bottom - 1 && box.right > line.right + 1
    return [...meta.children].filter((part) => isCut(part.getBoundingClientRect())).map((part) => `${part.textContent} in ${Math.round(line.width)}px`)
  }
  const range = document.createRange()
  const lines = (node, { 0: word, index }) => {
    range.setStart(node, index)
    range.setEnd(node, index + word.length)
    return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size
  }
  const texts = [...root.querySelectorAll('.cal-ev__t')].flatMap((title) => [...title.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE))
  return {
    times: root.querySelectorAll('.cal-ev__meta').length,
    words: texts.length,
    cut: [...root.querySelectorAll('.cal-ev__meta')].flatMap(cutIn),
    broken: texts.flatMap((node) => [...node.textContent.matchAll(/\S+/g)].filter((word) => lines(node, word) > 1).map((word) => word[0])),
  }
}

async function overlaps() {
  for (const { what, data } of [{ what: 'work over a meeting and time away', data: OVER }, { what: 'eight at once', data: FULL }]) await withPage({ data }, async (page) => {
    await openChat(page)
    const tab = await openTab(page)
    await tab.getByRole('button', { name: /^At risk, unscheduled and repeating/ }).click()
    await page.mouse.move(0, 0)
    await page.waitForTimeout(500)
    const { pairs, under } = await tab.evaluate(dealt)
    say(`The later of two lies over the earlier, ${what}`, under.length === 0 && pairs > 1, under.join('; ') || `${pairs} pairs that overlap`)
  })
}

async function fits() {
  await withPage({}, async (page) => {
    await openChat(page)
    const tab = await openTab(page)
    for (const lists of ['shut', 'open']) {
      if (lists === 'open') await tab.getByRole('button', { name: /^At risk, unscheduled and repeating/ }).click()
      await page.waitForTimeout(500)
      const { cut, broken, times, words: titles } = await tab.evaluate(whole)
      say(`Rule 8, whole words and times, lists ${lists}`, cut.length === 0 && broken.length === 0 && times > 10 && titles > 10, [...cut, ...broken.map((word) => `${word} broken`)].join('; ') || `${times} times and ${titles} titles at 1440 by 900`)
    }
  })
  for (const height of [900, 600]) await withPage({ height }, async (page) => {
    await openChat(page)
    const tab = await openTab(page)
    await tab.getByRole('button', { name: 'Add to the calendar' }).click()
    await page.getByRole('menuitem', { name: /^Repeating Todo/ }).click()
    const form = page.getByRole('dialog', { name: 'New repeating Todo' })
    const save = await form.getByRole('button', { name: 'Save' }).boundingBox()
    const panel = await form.boundingBox()
    say(`An editor keeps its buttons in view, ${height}px tall`, save.y + save.height <= panel.y + panel.height && panel.y + panel.height <= height, `Save ends at ${Math.round(save.y + save.height)}px and the longest panel at ${Math.round(panel.y + panel.height)}px`)
  })
}

/** Everything about the drawn week that can be asked of computed styles. */
async function styles(theme) {
  await withPage({ theme, data: FULL }, async (page) => {
    await openChat(page)
    const tab = await openTab(page)
    await scrollTo(tab, 7.4)
    const found = { ...await tab.evaluate(ground), ...await tab.evaluate(cards), ...await tab.evaluate(words) }
    say(`Rule 2, one ground (${theme})`, found.holders.length === 0, found.holders.join('; ') || 'nothing that holds the grid has a ground or a corner of its own')
    say(`Rule 7, no border (${theme})`, found.bordered === 0, `${found.bordered} of ${found.work} coloured blocks have one`)
    say(`Rule 8, the title wins (${theme})`, found.cut.length === 0 && found.hourTall > 5, found.cut.join('; ') || `none of ${found.hourTall} titles of four words or fewer is cut in a block an hour tall and a column wide`)
    say(`Rule 9, one icon at most (${theme})`, found.icons === 0, `${found.icons} blocks have more`)
    say(`Rule 11, one filled button (${theme})`, found.filled.length === 1, found.filled.join(', '))
    say(`Rule 12, now crosses no title (${theme})`, found.crossed === 0 && found.met > 0, `it meets ${found.met} block under way and passes behind ${found.met - found.crossed}`)
    say(`Rule 14, text sizes (${theme})`, found.smallest >= 11 && found.heavier === 0, `smallest ${found.smallest}px, ${found.heavier} times larger or heavier than their title`)
    say(`Rule 15, a block's name says its board (${theme})`, found.unnamed === 0, `${found.unnamed} of ${found.work} do not`)
  })
}

async function quiet() {
  await withPage({ data: MOVED }, async (page) => {
    await openChat(page)
    const tab = await openTab(page)
    const status = await tab.getByTestId('scheduler-status').boundingBox()
    const tinted = await tab.evaluate((root) => [...root.querySelectorAll('*')].filter((el) => {
      const box = el.getBoundingClientRect()
      const { backgroundColor } = getComputedStyle(el)
      return box.width > root.clientWidth * 0.8 && box.height < 200 && box.height > 4 && backgroundColor !== 'rgba(0, 0, 0, 0)'
    }).length)
    say('Rule 3, no bands', tinted === 0 && Math.round(status.height) === 32, `${tinted} tinted rows over the grid; the scheduler is one button ${Math.round(status.height)}px tall`)
  })
  await withPage({}, async (page) => {
    await openChat(page)
    await openSection(page)
    const side = page.getByRole('complementary', { name: 'Calendar' })
    await side.getByRole('button', { name: /Write the onboarding guide/ }).first().waitFor()
    const red = await side.evaluate((root) => {
      const probe = document.body.appendChild(document.createElement('i'))
      probe.style.color = 'var(--danger)'
      const danger = getComputedStyle(probe).color
      probe.remove()
      return [...root.querySelectorAll('*')].filter((el) => [getComputedStyle(el).fill, getComputedStyle(el).color, getComputedStyle(el).backgroundColor].includes(danger) && el.closest('svg') === el).map((el) => el.closest('button')?.getAttribute('aria-label'))
    })
    say('Rules 4 and 5, red is for late', red.length === 1 && red[0].includes('will be missed'), `${red.length} red in the sidebar: ${red.join(', ')}`)
    for (let step = 0; step < 4; step += 1) await side.getByRole('button', { name: 'Next day' }).click()
    const strips = await side.getByTestId('strips').count()
    say('Rule 10, nothing to say, nothing drawn', strips === 0 && !(await side.textContent()).includes('No deadline'), `${strips} rows over the hours on a day with nothing due`)
  })
}

/** Where 12:00 is in the sidebar the moment it opens, and once it is filled. */
async function steady() {
  const noon = (side) => side.evaluate((root) => [...root.querySelectorAll('.cal-gut span')].find((el) => el.textContent === '12:00').getBoundingClientRect().top)
  await withPage({ slow: 1500 }, async (page) => {
    await openChat(page)
    await openSection(page)
    const side = page.getByRole('complementary', { name: 'Calendar' })
    const before = await noon(side)
    const said = await side.textContent()
    await side.getByTestId('hours-scroll').waitFor({ timeout: 15_000 })
    await side.getByTestId('strips').waitFor()
    const after = await noon(side)
    say('Rule 13, the frame does not move', Math.abs(before - after) < 1 && !/loading/i.test(said), `12:00 at ${before.toFixed(1)}px when it opens and ${after.toFixed(1)}px when it is filled; nothing says "Loading"`)
  })
}

async function picked() {
  await withPage({}, async (page) => {
    await openChat(page)
    const tab = await openTab(page)
    await scrollTo(tab, 8.75)
    const ink = await tab.evaluate((root) => getComputedStyle(root.querySelector('.cal-page')).color)
    const rings = []
    for (const name of [/^Write the onboarding guide/, /^Answer the refund queue/, /^Write up the pricing/, /^Book the offsite/]) {
      const card = tab.getByRole('button', { name }).first()
      await card.click()
      await page.waitForTimeout(300)
      rings.push(await card.evaluate((el) => { const { outlineColor, outlineWidth, outlineOffset } = getComputedStyle(el); return [outlineColor, outlineWidth, outlineOffset].join(' ') }))
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
    }
    say('Rule 16, an ink ring with a gap', rings.every((ring) => ring === `${ink} 2px 1.5px`), `a block of each board: ${[...new Set(rings)].join(' / ')}`)
  })
}

try {
  await timeOpening()
  if (process.env.HUNDREDFOLD_MEASURE !== 'times') {
    await ruleOne()
    await phoneWithTabs()
    await stacked('eight at once', FULL)
    await stacked('quarter hours over blocked time', SHORT)
    await styles('light')
    await styles('dark')
    await fits()
    await overlaps()
    await quiet()
    await steady()
    await picked()
  }
} finally {
  await browser.close()
}
fs.writeFileSync(path.join(outDir, 'measure.json'), `${JSON.stringify(results, null, 2)}\n`)
const broken = results.filter(({ ok }) => !ok)
if (broken.length) {
  console.error(`${broken.length} broken`)
  process.exit(1)
}
