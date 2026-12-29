// Records making blocked time by dragging on the calendar's empty hours, as one short video for the pull request:
//
//   node grid-video.mjs <sandbox-home> <base-url> <out-dir>
//
// The week opens on the day's start; a drag down an empty stretch draws the slot, the menu opens beside it headed
// with the day and times, Block time opens with that time filled in, and saving it puts the block there. A caption
// names each step, and the script checks what it shows as it goes, so the video is evidence and not only a film.
// Writes <out-dir>/calendar-drag-to-create.webm. Run it through scripts/capture-ui.sh with
// HUNDREDFOLD_CAPTURE_TOOL=grid-video.mjs, HUNDREDFOLD_CAPTURE_BROWSER=chromium and a calendar-grid screen name
// (which seeds a calendar with the calendar on and a fortnight of work).
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { authHeaders } from './sandbox-auth.mjs'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: grid-video.mjs <sandbox-home> <base-url> <out-dir>')
fs.mkdirSync(outDir, { recursive: true })

const VIEWPORT = { width: 1440, height: 900 }
const DWELL = Number(process.env.HUNDREDFOLD_VIDEO_DWELL_MS ?? 1200)
const browser = await chromium.launch()
const videoDir = fs.mkdtempSync(path.join(outDir, '.video-'))
const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: 'light', extraHTTPHeaders: authHeaders(sandboxHome), recordVideo: { dir: videoDir, size: VIEWPORT } })
await context.addInitScript(() => {
  localStorage.setItem('hundredfold-onboarded', 'true')
  localStorage.setItem('hundredfold-theme', 'light')
})
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(String(error)))

async function caption(text) {
  await page.evaluate((words) => {
    let bar = document.getElementById('video-caption')
    if (!bar) {
      bar = document.createElement('div')
      bar.id = 'video-caption'
      bar.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:99999;padding:6px 14px;border-radius:999px;background:#111;color:#fff;font:600 14px system-ui;pointer-events:none'
      document.body.append(bar)
    }
    bar.textContent = words
  }, text)
  await page.waitForTimeout(DWELL)
}

const check = (ok, what) => { if (!ok) throw new Error(`video check failed: ${what}`) }

try {
  const now = new Date()
  now.setHours(10, 30, 0, 0)
  await page.clock.setFixedTime(now)
  await page.goto(`${baseUrl}/calendar`, { waitUntil: 'networkidle' })
  const turnOn = page.getByRole('button', { name: 'Turn on calendar' })
  const hours = page.getByTestId('hours-scroll')
  await hours.or(turnOn).waitFor({ timeout: 15_000 })
  if (await turnOn.isVisible()) await turnOn.click()
  await hours.waitFor({ timeout: 15_000 })
  await caption('The week: all 24 hours, opening where the day starts')

  const column = page.locator('[data-cal-column]').nth(4)
  const place = async (minute) => {
    const box = await column.boundingBox()
    return { x: box.x + box.width / 2, y: box.y + (minute / 1440) * box.height }
  }
  // Bring 11:00 to 13:00 into view once, then work out the pointer's places.
  const height = (await column.boundingBox()).height
  await hours.evaluate((el, top) => { el.scrollTop = top }, (12 * 60 / 1440) * height - 200)
  await page.waitForTimeout(400)
  await caption('Drag down an empty stretch to choose a time')
  const from = await place(11 * 60)
  const to = await place(12 * 60 + 20)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, (from.y + to.y) / 2, { steps: 8 })
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.waitForTimeout(500)
  await page.mouse.up()
  const menu = page.getByRole('menu')
  await menu.waitFor({ timeout: 5_000 })
  check(/11:00–12:30/.test(await menu.textContent()), 'the menu names the slot 11:00–12:30')
  await caption('The slot is drawn, with a menu beside it headed with its day and times')

  await page.getByRole('menuitem', { name: 'Block time…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor({ timeout: 5_000 })
  check((await dialog.getByLabel('Start').inputValue()) === '11:00' && (await dialog.getByLabel('End').inputValue()) === '12:30', 'the editor opens with 11:00 to 12:30')
  await dialog.getByLabel('Title (optional)').fill('Focus time')
  await dialog.getByLabel('Note (optional)').fill('No meetings, please')
  await caption('Block time opens with that time filled in')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
  const card = hours.getByRole('button', { name: /^Focus time/ })
  await card.waitFor({ timeout: 10_000 })
  await caption('Saved: hatched, with its note inside')

  await card.focus()
  await caption('Select it and press Delete to take it away; Undo is in Recent changes')
  await page.keyboard.press('Delete')
  await card.waitFor({ state: 'detached', timeout: 10_000 })
  await caption('Deleted')
  check(errors.length === 0, `no page errors (${errors[0] ?? ''})`)
} finally {
  await context.close()
  await browser.close()
  const [file] = fs.readdirSync(videoDir).filter((name) => name.endsWith('.webm'))
  if (file) fs.renameSync(path.join(videoDir, file), path.join(outDir, 'calendar-drag-to-create.webm'))
  fs.rmSync(videoDir, { recursive: true, force: true })
}
