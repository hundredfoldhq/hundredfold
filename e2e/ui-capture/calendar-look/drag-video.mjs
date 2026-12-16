// Records View all being dragged from the calendar's sidebar into the tabs, between two that are open, and then beside a pane.
//
//   HUNDREDFOLD_CAPTURE_TOOL=calendar-look/drag-video.mjs HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_BROWSER=chromium \
//     scripts/capture-ui.sh <out-dir>
//
// Exits 1 when the calendar does not land where it was let go of. Writes <out-dir>/view-all-drag.webm and a still of the drag.
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { answering, openSection } from '../screens-calendar-look.mjs'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
const { token } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'gateway.json'), 'utf8'))
const fixtures = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))
const size = { width: 1280, height: 800 }
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: size, colorScheme: 'light', serviceWorkers: 'block', recordVideo: { dir: outDir, size }, extraHTTPHeaders: { authorization: `Bearer ${token}` } })
await context.addInitScript(() => { localStorage.setItem('hundredfold-theme', 'light'); localStorage.setItem('hundredfold-onboarded', 'true') })
const page = await context.newPage()
await answering()(page)

/** A caption, and a pointer, neither of which a recording has of its own. */
async function dress() {
  await page.evaluate(() => {
    const note = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'note' }))
    note.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99;padding:8px 16px;border-radius:12px;background:#18181b;color:#fff;font:500 15px Inter,sans-serif;pointer-events:none'
    const dot = document.body.appendChild(document.createElement('div'))
    dot.style.cssText = 'position:fixed;z-index:99;width:16px;height:16px;margin:-8px;border-radius:50%;background:#0068d766;border:2px solid #0068d7;pointer-events:none'
    /** @param {any} event */
    const follow = (event) => { dot.style.left = `${event.clientX}px`; dot.style.top = `${event.clientY}px` }
    for (const type of ['mousemove', 'dragover', 'drag']) window.addEventListener(type, (event) => { if (/** @type {any} */ (event).clientX) follow(event) }, true)
  })
}
const say = async (text, pause = 1200) => { await page.evaluate((words) => { document.getElementById('note').textContent = words }, text); await page.waitForTimeout(pause) }
const tabs = () => page.locator('[data-pane-tab-group]').evaluateAll((groups) => groups.map((group) => [...group.querySelectorAll('[data-pane-tab-id]')].map((tab) => tab.textContent.trim())))
const centre = async (place) => { const box = await place.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, right: box.x + box.width, box } }

/** The browser's own drag: a press, a few steps, and the release, as a hand makes them. */
async function dragTo({ x, y }, still) {
  const from = await centre(page.getByRole('link', { name: 'View all: open the Calendar tab' }))
  await page.mouse.move(from.x, from.y, { steps: 12 })
  await page.waitForTimeout(400)
  await page.mouse.down()
  await page.mouse.move(from.x + 12, from.y + 6, { steps: 4 })
  await page.mouse.move(x, y, { steps: 40 })
  await page.waitForTimeout(900)
  if (still) await page.screenshot({ path: path.join(outDir, `${still}.png`) })
  await page.mouse.up()
  await page.waitForTimeout(1200)
}

const problems = []
try {
  await page.goto(`${baseUrl}/?session=${fixtures.chatSession}`, { waitUntil: 'networkidle' })
  await page.getByText('Add a step for the changelog').first().waitFor()
  await dress()
  await say('Two chats are open in the tabs', 300)
  // Kept, and not a preview that the next would take the place of.
  await page.locator('[data-pane-tab-id]').first().dblclick()
  await page.getByText('Delegation flow').first().dblclick()
  await page.waitForTimeout(1000)
  await openSection(page)
  await say('Calendar, in the rail. View all is at the top of its sidebar')
  const strip = page.locator('[data-pane-tab-group]').first()
  const first = await centre(strip.locator('[data-pane-tab-id]').first())
  await say('Drag it to a place in the tabs', 700)
  await dragTo({ x: first.right + 6, y: first.y }, 'view-all-drag')
  const [order] = await tabs()
  console.log(`tabs after the drop: ${order.join(' | ')}`)
  if (order.length !== 3 || !order[1].includes('Calendar')) problems.push(`the calendar is not between the two chats: ${order.join(' | ')}`)
  await say('It is the tab it was let go of at', 1800)
  await strip.locator('[data-pane-tab-id]').first().click()
  await say('Or to the edge of a pane, to have it beside a chat', 900)
  const pane = await page.getByTestId('chat-grid').boundingBox()
  await dragTo({ x: pane.x + pane.width - 40, y: pane.y + pane.height / 3 }, 'view-all-drag-pane')
  const groups = await tabs()
  console.log(`panes after the drop: ${groups.map((group) => `[${group.join(' | ')}]`).join(' ')}`)
  if (groups.length !== 2 || !groups[1].some((name) => name.includes('Calendar'))) problems.push('the calendar is not in a pane of its own')
  if (groups.flat().filter((name) => name.includes('Calendar')).length !== 1) problems.push('the calendar is open twice')
  await say('One calendar, where it was put', 2000)
} catch (error) {
  problems.push(String(error.message).split('\n')[0])
  await page.screenshot({ path: path.join(outDir, 'failed.png') })
}
const video = page.video()
await context.close()
fs.renameSync(await video.path(), path.join(outDir, 'view-all-drag.webm'))
await browser.close()
for (const problem of problems) console.error(`! ${problem}`)
process.exit(problems.length ? 1 : 0)
