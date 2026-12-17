// Walks the calendar with nothing but the keyboard: View all, the week, the lists, an editor and its times, and back.
//
//   HUNDREDFOLD_CAPTURE_TOOL=calendar-look/keyboard.mjs HUNDREDFOLD_CAPTURE_SEED_CALENDAR=1 HUNDREDFOLD_CAPTURE_BROWSER=chromium \
//     scripts/capture-ui.sh <out-dir>
//
// Prints each step and exits 1 when one does not do what it should, or when the focus is somewhere nobody can see it.
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { answering, openSection } from '../screens-calendar-look.mjs'

const [sandboxHome, baseUrl] = process.argv.slice(2)
const { token } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'gateway.json'), 'utf8'))
const fixtures = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block', extraHTTPHeaders: { authorization: `Bearer ${token}` } })
await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
const page = await context.newPage()
await answering()(page)
let failed = 0

const focused = () => page.evaluate(() => {
  const el = document.activeElement
  if (!el || el === document.body) return { name: '(nothing)', seen: false }
  const box = el.getBoundingClientRect()
  return { name: (el.getAttribute('aria-label') ?? /** @type {HTMLInputElement} */ (el).labels?.[0]?.textContent ?? el.textContent ?? '').trim(), seen: box.width > 0 && box.bottom > 0 && box.top < innerHeight }
})
async function expectFocus(step, name) {
  const at = await focused()
  const ok = at.seen && name.test(at.name)
  if (!ok) failed += 1
  console.log(`${ok ? '  ' : '! '}${step}: ${at.name.slice(0, 80)}`)
}
/** Tab until the focus is on what is named, or it has gone round. */
async function tabTo(step, name, key = 'Tab') {
  for (let count = 0; count < 90; count += 1) {
    await page.keyboard.press(key)
    const at = await focused()
    if (name.test(at.name)) return expectFocus(`${step} (${count + 1} × ${key})`, name)
  }
  return expectFocus(step, name)
}
async function expectSeen(step, place) {
  const ok = await place.first().waitFor({ timeout: 4000 }).then(() => true, () => false)
  if (!ok) failed += 1
  console.log(`${ok ? '  ' : '! '}${step}`)
}

try {
  await page.goto(`${baseUrl}/?session=${fixtures.chatSession}`, { waitUntil: 'networkidle' })
  await page.getByText('Add a step for the changelog').first().waitFor()
  await openSection(page)
  const side = page.getByRole('complementary', { name: 'Calendar' })
  await side.getByRole('button', { name: /Write the onboarding guide/ }).first().waitFor()
  await tabTo('to View all', /^View all/)
  await tabTo('the day, chosen from a month', /Choose a day$/)
  await tabTo('the rows that are due', /Offsite trains/)
  await tabTo('a block', /^Write the onboarding guide/)
  await page.keyboard.press('Enter')
  await expectSeen('Enter opens it', page.getByTestId('block-detail'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  await expectFocus('Escape goes back to it', /^Write the onboarding guide/)
  await side.getByRole('link', { name: /^View all/ }).focus()
  await page.keyboard.press('Enter')
  const tab = page.getByTestId('pane-calendar-view')
  await expectSeen('Enter on View all opens the tab', tab.getByTestId('time-grid'))
  await tab.getByRole('button', { name: 'Previous week' }).focus()
  await tabTo('the scheduler', /^Scheduler: /)
  await page.keyboard.press('Enter')
  await expectSeen('Enter opens what it has done', page.getByTestId('scheduler-bar'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  await expectFocus('Escape goes back to it', /^Scheduler: /)
  await tabTo('Add', /^Add to the calendar/)
  await page.keyboard.press('Enter')
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  const form = page.getByRole('dialog', { name: 'Fixed event' })
  await expectSeen('Down and Enter open a Fixed event beside it', form)
  await expectFocus('which begins at its title', /^Title/)
  await page.keyboard.type('Open evening')
  await tabTo('its start', /^Start$/)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('1905')
  await tabTo('its end', /^End$/)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('24:00')
  await page.keyboard.press('Tab')
  const times = [await form.getByRole('combobox', { name: 'Start' }).inputValue(), await form.getByRole('combobox', { name: 'End' }).inputValue()]
  const read = times.join(' to ') === '19:05 to 24:00'
  if (!read) failed += 1
  console.log(`${read ? '  ' : '! '}1905 and 24:00, typed, are ${times.join(' to ')}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await expectFocus('Escape closes it and goes back to', /^Add to the calendar/)
  await tabTo('a day, to open it', /^Wednesday 7 Oct\. Open the day$/)
  await tabTo('its menu', /^Change Wednesday 7 Oct$/)
} finally {
  await browser.close()
}
if (failed) process.exitCode = 1
