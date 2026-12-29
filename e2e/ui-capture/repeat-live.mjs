// The repeating Todo's editor against a live sandbox: opened from the page of a Todo a repeat made, its scheduling fields set, saved,
// read back after a reload, and then given to the Todos a new repeat makes.
//
//   HUNDREDFOLD_CAPTURE_TOOL=repeat-live.mjs scripts/capture-ui.sh <out-dir>
//
// Exits non-zero when a check fails, and photographs the Todo's page and the editor, in light and dark and on a phone.
import fs from 'node:fs'
import path from 'node:path'
import { firefox } from '@playwright/test'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: repeat-live.mjs <sandbox-home> <base-url> <out-dir>')
const { token } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'gateway.json'), 'utf8'))
const { plannedTodos } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))
const headers = { authorization: `Bearer ${token}` }

async function call(method, url, body) {
  const res = await fetch(baseUrl + url, { method, headers: { ...headers, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`)
  return res.json()
}

const failures = []
function check(what, got, wanted) {
  const same = Object.entries(wanted).every(([key, value]) => JSON.stringify(got?.[key] ?? null) === JSON.stringify(value))
  if (same) console.log(`PASS ${what}: ${JSON.stringify(wanted)}`)
  else failures.push(`${what}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(wanted)}`)
}

const browser = await firefox.launch()
async function open(viewport, theme, more = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme, reducedMotion: 'reduce', extraHTTPHeaders: headers, ...more })
  await context.addInitScript((shown) => { localStorage.setItem('hundredfold-onboarded', 'true'); localStorage.setItem('hundredfold-theme', shown) }, theme)
  return context.newPage()
}
const DESKTOP = { width: 1440, height: 900 }
const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.png`) })

/** From the Todo's own page, by its "Repeats …" line. */
async function openRepeat(page) {
  await page.goto(`${baseUrl}/todos/${plannedTodos.occurrence}`, { waitUntil: 'networkidle' })
  const properties = page.getByTestId('task-properties-toggle')
  if (await properties.isVisible()) await properties.click()
  await page.getByTestId('rail-repeat').click()
  const dialog = page.getByRole('dialog', { name: 'Edit repeating Todo' })
  await dialog.getByTestId('series-rail').waitFor({ timeout: 20_000 })
  await dialog.getByRole('button', { name: /^Hours/ }).waitFor()
  return dialog
}
const rowOf = async (dialog, id) => (await dialog.getByTestId(`rail-schedule-${id}`).getAttribute('aria-label')) ?? ''
async function choose(dialog, row, choice) {
  await dialog.getByTestId(row).click()
  await dialog.getByTestId(choice).click()
}
/** The calendar's one schedule, which both repeats are given by name. */
async function chooseHours(dialog) {
  await dialog.getByTestId('rail-schedule-schedule').click()
  const named = dialog.locator('[data-testid^="schedule-schedule-"]:not([data-testid="schedule-schedule-default"])').first()
  const id = (await named.getAttribute('data-testid')).replace('schedule-schedule-', '')
  await named.click()
  return id
}

try {
  const { workItem, repeat } = { ...await call('GET', `/api/work-items/${plannedTodos.occurrence}`), ...await call('GET', `/api/work-items/${plannedTodos.occurrence}/schedule`) }
  const seriesOf = async (id) => (await call('GET', '/api/calendar/series')).series.find((series) => series.id === id)
  const before = await seriesOf(repeat.seriesId)
  // A field the editor is never asked to change, set from outside it: a save must leave it.
  await call('PATCH', `/api/calendar/series/${before.id}`, { template: { body: 'Around the park and back.', priority: 3 } })

  const page = await open(DESKTOP, 'light')
  await page.goto(`${baseUrl}/todos/${workItem.id}`, { waitUntil: 'networkidle' })
  await page.getByTestId('rail-repeat').waitFor()
  await shot(page, 'todo-light')
  let dialog = await openRepeat(page)
  await shot(page, 'editor-light')
  await dialog.getByTestId('rail-schedule-chunk').click()
  await shot(page, 'editor-min-chunk')
  await dialog.getByTestId('schedule-chunk-whole').click()
  await choose(dialog, 'rail-schedule-cap', 'schedule-cap-120')
  const hours = await chooseHours(dialog)
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  check('saved on the repeat', (await seriesOf(before.id)).template, { ...before.template, body: 'Around the park and back.', priority: 3, noChunks: true, dailyCapMin: 120, scheduleId: hours })

  await page.reload({ waitUntil: 'networkidle' })
  dialog = await openRepeat(page)
  check('read back after a reload', { chunk: await rowOf(dialog, 'chunk'), cap: await rowOf(dialog, 'cap') }, { chunk: 'Min chunk, Don\'t split', cap: 'Daily cap, 2h a day' })
  if (/Default|Custom/.test(await rowOf(dialog, 'schedule'))) failures.push(`the hours are not named: ${await rowOf(dialog, 'schedule')}`)
  await shot(page, 'editor-saved')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // A new one, every day from today, makes its first Todo as it is saved.
  await page.goto(`${baseUrl}/calendar`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Add to the calendar' }).click()
  await page.getByRole('menuitem', { name: /Repeating Todo/ }).click()
  dialog = page.getByRole('dialog', { name: 'New repeating Todo' })
  await dialog.getByLabel('Title').fill('Sort the post')
  await dialog.getByTestId('rail-schedule-rule').click()
  await dialog.getByTestId('series-unit-daily').click()
  await shot(page, 'editor-new')
  await page.keyboard.press('Escape')
  await choose(dialog, 'series-priority', 'priority-option-1')
  await choose(dialog, 'rail-schedule-estimate', 'schedule-estimate-120')
  await dialog.getByTestId('rail-schedule-chunk').click()
  await dialog.getByTestId('schedule-duration').fill('45m')
  await dialog.getByTestId('schedule-duration').press('Enter')
  await choose(dialog, 'rail-schedule-cap', 'schedule-cap-60')
  await chooseHours(dialog)
  await choose(dialog, 'rail-schedule-deadline', 'schedule-deadline-hard')
  // Last, so that Save is pressed with the description still being typed in.
  await dialog.getByTestId('task-body-read').click()
  await dialog.getByTestId('task-body-editor').waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'task-body-editor')
  await page.keyboard.type('Bills **first**.')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  const made = (await call('GET', '/api/calendar/series')).series.find((series) => series.template.title === 'Sort the post')
  const todoId = made?.occurrences[0]?.todoId
  if (!todoId) throw new Error('the new repeat made no Todo')
  check('the Todo it made', (await call('GET', `/api/work-items/${todoId}`)).workItem, { title: 'Sort the post', body: 'Bills **first**.', priority: 1 })
  check('and its scheduling', await call('GET', `/api/work-items/${todoId}/schedule`), { estimateMin: 120, minChunkMin: 45, noChunks: false, dailyCapMin: 60, scheduleId: hours, deadlineKind: 'hard' })

  // Escape closes what is open in front: the picker, and only then the editor.
  dialog = await openRepeat(page)
  await dialog.getByTestId('rail-schedule-cap').click()
  await page.keyboard.press('Escape')
  const standing = { picker: await dialog.getByTestId('schedule-picker-cap').count(), editor: await dialog.count() }
  check('Escape over an open picker', standing, { picker: 0, editor: 1 })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // Typed in a picker and not set there: leaving the picker takes it, Save has it, and what it cannot use stops it.
  const newRepeat = async (on, title) => {
    await on.goto(`${baseUrl}/calendar`, { waitUntil: 'networkidle' })
    await on.getByRole('button', { name: 'Add to the calendar' }).click()
    await on.getByRole('menuitem', { name: /Repeating Todo/ }).click()
    const made = on.getByRole('dialog', { name: 'New repeating Todo' })
    if (title) await made.getByLabel('Title').fill(title)
    return made
  }
  const titled = async (title) => (await call('GET', '/api/calendar/series')).series.find((series) => series.template.title === title)
  /** @type {[title: string, row: string, field: string, wrong: string, text: string, read: (series: any) => { value: any }][]} */
  const typed = [
    ['Typed fixed', 'rail-schedule-fixed', 'series-fixed-time', '8x', '08:00', (series) => ({ value: series?.fixedTime })],
    ['Typed preferred', 'rail-schedule-preferred', 'schedule-preferred-time', 'noon', '08:00', (series) => ({ value: series?.template.preferredTime })],
    ['Typed chunk', 'rail-schedule-chunk', 'schedule-duration', '9h', '45m', (series) => ({ value: series?.template.minChunkMin })],
  ]
  for (const [title, row, field, wrong, text, read] of typed) {
    const form = await newRepeat(page, title)
    const save = form.getByRole('button', { name: 'Save', exact: true })
    await form.getByTestId(row).click()
    await form.getByTestId(field).fill(wrong)
    // Save is out of reach while a picker is open: a press outside closes it, taking what was typed, and Save is the next.
    await form.getByLabel('Title').click()
    await save.click()
    await form.getByRole('alert').waitFor()
    if (field === 'series-fixed-time') await shot(page, 'editor-cannot-use')
    check(`${title}, one it cannot use`, { row: await form.getByTestId(row).getAttribute('aria-label'), saved: Boolean(await titled(title)) }, { row: `${{ fixed: 'Fixed time', preferred: 'Preferred time', chunk: 'Min chunk' }[title.slice(6)]}, Can't use “${wrong}”`, saved: false })
    await form.getByTestId(row).click()
    await form.getByTestId(field).fill(text)
    await form.getByLabel('Title').click()
    await save.click()
    await form.waitFor({ state: 'detached' })
    check(title, read(await titled(title)), { value: text === '45m' ? 45 : text })
  }

  // The description alone is something to lose, from its first letter.
  const describe = async (on, form, how, text) => {
    await form.getByTestId('task-body-read')[how]()
    await on.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'task-body-editor')
    await on.keyboard.type(text)
  }
  await describe(page, await newRepeat(page), 'click', 'a')
  const followTodos = () => page.locator('a[href="/todos"]').first().evaluate((el) => /** @type {HTMLElement} */ (el).click())
  await followTodos()
  await page.getByRole('alertdialog', { name: 'Leave the calendar?' }).waitFor()
  check('leaving with only a description typed', { path: new URL(page.url()).pathname }, { path: '/calendar' })
  await page.getByRole('button', { name: 'Leave', exact: true }).click()
  await page.waitForURL('**/todos')
  // And in one opened from a Todo's page, which nothing on the calendar holds.
  await describe(page, await openRepeat(page), 'click', 'a')
  await followTodos()
  await page.getByRole('alertdialog', { name: 'Leave the calendar?' }).waitFor()
  check('and in the one opened from a Todo', { path: new URL(page.url()).pathname }, { path: '/calendar' })

  // By touch in Firefox, a press on Save does not take the focus out of the description first.
  const touch = await open({ width: 390, height: 844 }, 'light', { hasTouch: true })
  const tapped = await openRepeat(touch)
  await describe(touch, tapped, 'tap', ' And home.')
  await tapped.getByRole('button', { name: 'Save', exact: true }).tap()
  await tapped.waitFor({ state: 'detached' })
  check('a description saved by touch', (await seriesOf(before.id)).template, { body: 'Around the park and back. And home.' })

  const night = await open(DESKTOP, 'dark')
  await openRepeat(night)
  await shot(night, 'editor-dark')
  const phone = await open({ width: 390, height: 844 }, 'light')
  dialog = await openRepeat(phone)
  await shot(phone, 'editor-phone')
  await dialog.getByTestId('rail-schedule-cap').click()
  await phone.getByRole('dialog', { name: 'Daily cap' }).waitFor()
  await shot(phone, 'editor-phone-cap')
} catch (error) {
  failures.push(String(error?.stack ?? error))
} finally {
  await browser.close()
}
for (const failure of failures) console.error(`FAIL ${failure}`)
process.exit(failures.length ? 1 : 0)
