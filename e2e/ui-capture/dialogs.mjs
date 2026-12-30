// Drives the dialogs, the attachment viewer and the phone sheets in a real browser and checks how they behave.
//
//   node dialogs.mjs <sandbox-home> <base-url> <out-dir>
//
// Runs in the browser HUNDREDFOLD_CAPTURE_BROWSER names (Firefox by default) and exits non-zero when a check
// fails. Checks, on the real routes: the new-Todo dialog (focus in, Escape, return of focus, a dirty draft
// asking before it goes, a press on the scrim), the phone's sheet and the picker sheet nested over it, the
// sprint planner (no dialog: it takes the board's body) opened from a menu and from the filter sheet, the
// attachment viewer opening as a tab, the page behind staying still, and a dialog or planner chunk that
// cannot be fetched. Photographs the open states to <out-dir>.
import fs from 'node:fs'
import path from 'node:path'
import { chromium, firefox } from '@playwright/test'
import { authHeaders } from './sandbox-auth.mjs'
import { createKit } from './menus-kit.mjs'
import { openChatMenu } from './chat-menu.mjs'

const [sandboxHome, baseUrl, outDir] = process.argv.slice(2)
if (!sandboxHome || !baseUrl || !outDir) throw new Error('usage: dialogs.mjs <sandbox-home> <base-url> <out-dir>')
fs.mkdirSync(outDir, { recursive: true })
const fixtures = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), 'utf8'))
const browser = await (process.env.HUNDREDFOLD_CAPTURE_BROWSER === 'chromium' ? chromium : firefox).launch()
const { results, check, assert, open, focusedLabel } = createKit({ browser, headers: authHeaders(sandboxHome), baseUrl })

const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }
const tid = (page, id) => page.getByTestId(id)
const gone = (page, id) => tid(page, id).waitFor({ state: 'detached', timeout: 5000 })
const insideDialog = (page, id) => tid(page, id).evaluate((el) => el.contains(document.activeElement))

/** The planner is open in the board's body: the sheet or menu that asked for it is gone, focus is on its way back to
 *  the board, and the way back closes it and shows the board again. */
async function plannerChecks(page, phone) {
  await tid(page, 'sprints-panel').waitFor({ timeout: 5000 })
  await page.waitForTimeout(500)
  assert(await tid(page, 'todo-filter-sheet').count() === 0, 'the sheet stayed')
  assert(await page.locator('[role="dialog"]').count() === 0, 'the planner opened as a dialog')
  assert(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'sprints-panel-close'), `focus ${await focusedLabel(page)}`)
  if (!phone) await shot(page, 'sprints-open')
  await press(page, tid(page, 'sprints-panel-close'), phone)
  await gone(page, 'sprints-panel')
  await newTodo(page).waitFor({ timeout: 5000 })
}
const press = (_page, locator, phone) => (phone ? locator.tap() : locator.click())
const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.png`) })
const newTodo = (page) => page.locator('[data-testid="todo-new"], [data-testid="todo-new-fab"]').locator('visible=true').first()

async function openNewTodo(page, phone = false) {
  await press(page, newTodo(page), phone)
  await tid(page, 'todo-new-title').waitFor({ timeout: 10000 })
  await page.waitForTimeout(400)
}

async function newTodoChecks() {
  await check('new Todo: focus goes in, Escape closes, focus returns to the button', async () => {
    const { page } = await open(DESKTOP, '/todos')
    await openNewTodo(page)
    const dialog = page.getByRole('dialog', { name: 'New todo' })
    assert(await dialog.evaluate((el) => el.contains(document.activeElement)), `focus ${await focusedLabel(page)}`)
    await shot(page, 'new-todo-open')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached', timeout: 5000 })
    await page.waitForTimeout(300)
    assert((await focusedLabel(page)).includes('New'), `focus after: ${await focusedLabel(page)}`)
  })
  await check('new Todo: a notice over it stays readable and pressable, and pressing it leaves the dialog open', async () => {
    const { page } = await open(DESKTOP, '/todos')
    await tid(page, 'board-copy-link').locator('visible=true').first().click()
    const notice = page.locator('[data-notice]')
    await notice.waitFor({ timeout: 5000 })
    await openNewTodo(page)
    assert(await notice.evaluate((el) => !el.closest('[inert], [aria-hidden="true"]')), 'the dialog hid the notice')
    await shot(page, 'new-todo-notice')
    await notice.getByRole('button', { name: 'Dismiss' }).click()
    await notice.waitFor({ state: 'detached', timeout: 2000 })
    await page.waitForTimeout(300)
    assert(await tid(page, 'todo-new-title').count(), 'the press closed the dialog')
  })
  await check('new Todo: a dirty draft asks before it goes, on Escape and on a press outside', async () => {
    const { page } = await open(DESKTOP, '/todos')
    await openNewTodo(page)
    await tid(page, 'todo-new-title').fill('A draft')
    await page.keyboard.press('Escape')
    await page.getByText('Discard this Todo draft?').waitFor({ timeout: 3000 })
    await page.mouse.click(5, 5)
    await page.waitForTimeout(300)
    assert(await tid(page, 'todo-new-title').count(), 'closed under the question')
    await page.getByRole('button', { name: 'Keep editing' }).click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Discard' }).click()
    await tid(page, 'todo-new-title').waitFor({ state: 'detached', timeout: 5000 })
  })
  await check('new Todo: a press on the scrim closes a clean dialog, and the board behind keeps its place', async () => {
    const { page } = await open(DESKTOP, '/todos')
    await openNewTodo(page)
    assert((await page.evaluate(() => document.documentElement.style.overflow)) === 'hidden', 'page not locked')
    await page.mouse.click(5, 5)
    await tid(page, 'todo-new-title').waitFor({ state: 'detached', timeout: 5000 })
    assert((await page.evaluate(() => document.documentElement.style.overflow)) !== 'hidden', 'lock left behind')
  })
}

async function phoneChecks() {
  await check('phone: the new-Todo sheet sits at the bottom; a picker sheet nests over it and Escape peels them in order', async () => {
    const { page } = await open(PHONE, '/todos')
    await openNewTodo(page, true)
    const sheet = page.getByRole('dialog', { name: 'New todo' })
    const box = await sheet.boundingBox()
    assert(box.y + box.height > PHONE.height - 20, `sheet is not at the bottom: ${JSON.stringify(box)}`)
    await press(page, tid(page, 'todo-new-priority-chip'), true)
    const picker = tid(page, 'todo-new-priority-sheet')
    await picker.waitFor({ timeout: 5000 })
    await page.waitForTimeout(400)
    await shot(page, 'new-todo-picker-sheet')
    assert(await insideDialog(page, 'todo-new-priority-sheet'), `focus ${await focusedLabel(page)}`)
    await page.keyboard.press('Escape')
    await gone(page, 'todo-new-priority-sheet')
    assert(await tid(page, 'todo-new-title').count(), 'the sheet closed with the picker')
    await page.waitForTimeout(300)
    assert((await focusedLabel(page)).includes('Priority'), `focus after picker: ${await focusedLabel(page)}`)
  })
  await check('phone: the filter sheet opens, Escape closes it, focus returns; Manage sprints opens the planner in the board', async () => {
    const { page } = await open(PHONE, '/todos')
    await press(page, tid(page, 'todo-mobile-filters'), true)
    await tid(page, 'todo-filter-sheet').waitFor({ timeout: 5000 })
    await page.waitForTimeout(400)
    await shot(page, 'filter-sheet-open')
    await page.keyboard.press('Escape')
    await gone(page, 'todo-filter-sheet')
    await page.waitForTimeout(300)
    assert((await focusedLabel(page)).includes('Filters'), `focus after sheet: ${await focusedLabel(page)}`)
    await press(page, tid(page, 'todo-mobile-filters'), true)
    await press(page, tid(page, 'todo-filter-sheet').getByRole('button', { name: /^Sprint/ }), true)
    await press(page, page.getByRole('button', { name: 'Manage sprints…' }), true)
    await plannerChecks(page, true)
  })
}

async function sprintAndAttachmentChecks() {
  await check('sprint planner from the filter menu: takes the board body with focus on the way back, which returns to the board', async () => {
    const { page } = await open(DESKTOP, '/todos')
    await tid(page, 'filter-chip-sprint').click()
    await tid(page, 'filter-panel-manage').click()
    await plannerChecks(page, false)
  })
  await check('an attachment opens in a view tab beside the Todo, never a dialog', async () => {
    const { page } = await open(DESKTOP, `/todos/${fixtures.todos[0]}`)
    await page.getByRole('tab', { name: /^Files/ }).click()
    await page.locator('[data-testid^="attachment-tile-"]').locator('visible=true').first().click()
    await tid(page, 'gateway-file-view').waitFor({ timeout: 10000 })
    assert(await page.locator('[role="dialog"]').count() === 0, 'the attachment opened in a dialog')
    const viewTab = page.locator('[data-pane-tab-id^="view:"]')
    assert(await viewTab.count() === 1, `view tabs: ${await viewTab.count()}`)
    assert(await viewTab.getAttribute('aria-selected') === 'true', 'the view tab is not the one in front')
    await shot(page, 'attachment-view-open')
  })
}

const abortChunk = (pattern) => (context) => context.route(pattern, (route) => route.abort())

async function failureChecks() {
  await check('a dialog chunk that cannot be fetched: the new-Todo dialog closes, says so, and the board stays usable', async () => {
    const { page, errors } = await open(DESKTOP, '/todos', { before: abortChunk(/new-todo-dialog-(?!lazy-)[^/]+\.js/) })
    await newTodo(page).click()
    await page.getByText("The new Todo dialog couldn't load. Reload the page and try again.").first().waitFor({ timeout: 5000 })
    assert((await page.locator('[data-testid="todo-new-loading"]').count()) === 0, 'scrim left behind')
    assert(await newTodo(page).isEnabled(), 'the board is not usable')
    // Global search imports the refused chunk and is warmed 2.5 s after load: wait past that, so every run sees it.
    await page.waitForTimeout(3000)
    // The refused chunk can be reported as a page error, by its own name or by global search's. Any other still fails.
    const unexpected = errors.filter((error) => !/(error loading|Failed to fetch) dynamically imported module: .*\/(new-todo-dialog-(?!lazy-)|global-search-)[^/]+\.js/.test(error))
    assert(unexpected.length === 0, `page errors: ${unexpected}`)
  })
  await check('the sprint planner chunk cannot be fetched: it closes and says so, each time it is asked for', async () => {
    const { page } = await open(DESKTOP, '/todos', { before: abortChunk(/sprints-panel-.*\.js/) })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await tid(page, 'filter-chip-sprint').click()
      await tid(page, 'filter-panel-manage').click()
      await page.getByText("The sprint planner couldn't load. Reload the page and try again.").first().waitFor({ timeout: 5000 })
      assert((await tid(page, 'sprints-panel').count()) === 0, 'a planner appeared')
      await page.keyboard.press('Escape')
    }
    assert(await newTodo(page).isEnabled(), 'the board is not usable')
  })
  await check('the shared dialog popup cannot be fetched: a dialog closes and says so', async () => {
    // A shell dialog asks for the shared popup lazily; the board's Todo pickers import it directly.
    const { page } = await open(DESKTOP, `/?session=${fixtures.chatSession}`, { before: abortChunk(/dialog-popup-.*\.js/) })
    await openChatMenu(page)
    await page.getByRole('menuitem', { name: /^delete session/i }).click()
    await page.getByText("The dialog couldn't load. Reload the page and try again.").first().waitFor({ timeout: 8000 })
    assert((await page.locator('[data-slot="dialog-loading"]').count()) === 0, 'scrim stuck')
    assert((await tid(page, 'ask-dialog').count()) === 0, 'a dialog appeared')
    assert(await page.locator('[data-chat-pane-menu-trigger], [data-more-menu]').locator('visible=true').first().isEnabled(), 'the chat is not usable')
  })
}

try {
  await newTodoChecks()
  await phoneChecks()
  await sprintAndAttachmentChecks()
  await failureChecks()
} finally {
  await browser.close()
}
const failed = results.filter((r) => !r.ok)
console.log(failed.length ? `\n${failed.length} of ${results.length} checks failed` : `\nall ${results.length} checks passed`)
process.exit(failed.length ? 1 : 0)
