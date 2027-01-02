// The owner's dialog for sharing a note, on a real gateway that asks who is there. The operator's account is confirmed, so
// that another owner of the instance reads nothing of the note until it is shared; the confirmation is taken back after.
// Whoever is given it here is a board member, in a member's own app. Every word is made up.
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, newOwnNote } from '../notes-tabs/notes-app'
import { serveApps } from './app-notes'
import { confirmOperator, invited, owner, restart, unconfirmOperator } from './two-people'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Share this note' })
const line = (page: Page) => tabOf(page).locator('[data-note-readers]')
const history = (page: Page) => tabOf(page).getByRole('complementary', { name: 'History' })
async function openHistory(page: Page): Promise<void> {
  await tabOf(page).getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'History' }).click()
}
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/share-${name}-${THEME}.png` })
}

test.beforeAll(() => restart(true))
let confirmed: Page | undefined
test.afterAll(async () => {
  if (confirmed) await unconfirmOperator(confirmed)
  restart(false)
})

async function pick(page: Page, label: string, option: string): Promise<void> {
  await dialog(page).getByRole('combobox', { name: label }).click()
  await page.getByRole('option', { name: option }).click()
}

// One run in Chromium found no person picker after a removal: the trace says why if it happens again, where the run
// keeps its files (HUNDREDFOLD_VERIFY_RETAIN_DIR).
test.use({ trace: 'retain-on-failure' })

test('the owner shares a note, changes what somebody may do and takes it back', async ({ browser }) => {
  test.setTimeout(240_000)
  const paired = await owner(browser)
  const first = await invited(browser, paired, 'Ivy Marsh')
  await confirmOperator(first)
  confirmed = first
  const rowan = await invited(browser, paired, 'Rowan Hale', 'member')
  await invited(browser, paired, 'Wren Cole', 'member')
  // Somebody who is given nothing, and so is there to be added still.
  await invited(browser, paired, 'Jude Park', 'member')
  await serveApps(first)
  await first.goto('/', { waitUntil: 'networkidle' })
  await first.locator('nav[aria-label="Primary"]').getByRole('button', { name: 'Notes', exact: true }).click()
  await intoNotes(first)
  await newOwnNote(first)
  await expect(tabOf(first)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(first).getByRole('textbox', { name: 'Title' }).click()
  await first.keyboard.type('Village fair')
  await first.keyboard.press('Enter')
  await first.keyboard.type('Stalls along the green.')
  await expect(tabOf(first).locator('[data-note-saving]')).toHaveText('Saved')
  const address = new URL(first.url()).pathname
  // There is a history to keep from whoever is given the note.
  await openHistory(first)
  await expect(history(first).locator('[data-change]')).not.toHaveCount(0)
  await history(first).getByRole('button', { name: 'Close history' }).click()
  await rowan.goto('/', { waitUntil: 'networkidle' })

  await tabOf(first).getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog(first)).toContainText('Anyone you add can use this note with their agents too.')
  await expect(dialog(first)).not.toContainText('which apps are in it')
  await expect(dialog(first).getByRole('button', { name: 'Share' })).toBeDisabled()
  // The focus is on the person picker, which opens nothing by itself.
  await expect(dialog(first).getByRole('combobox', { name: 'Person' })).toBeFocused()
  await expect(first.getByRole('listbox')).toHaveCount(0)
  await shot(first, 'empty')
  await dialog(first).getByRole('combobox', { name: 'Person' }).click()
  await expect(first.getByRole('option', { name: 'Wren Cole' })).toBeVisible()
  await shot(first, 'people-list')
  await first.keyboard.press('Escape')

  await pick(first, 'Person', 'Rowan Hale')
  await pick(first, 'What they may do', 'Can read')
  await dialog(first).getByRole('button', { name: 'Share' }).click()
  await expect(dialog(first).getByRole('button', { name: 'Rowan Hale: Can read' })).toBeVisible()
  // The line under the title says so at once.
  await expect(line(first)).toContainText('Rowan Hale can read it')

  await rowan.goto(address, { waitUntil: 'networkidle' })
  await expect(tabOf(rowan)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await expect(line(rowan)).toContainText('You can read it')
  await expect(tabOf(rowan).getByRole('button', { name: 'Share', exact: true })).toHaveCount(0)
  // Nothing of it from before the share is listed, and nothing says there was any: only the note as it was then.
  await openHistory(rowan)
  await expect(history(rowan).getByRole('button', { name: /^View the note at/ })).toHaveCount(1)
  await expect(history(rowan).locator('[data-change]')).toHaveCount(0)
  await expect(history(rowan)).not.toContainText(/before|since|shared|Ivy|Operator/i)
  await shot(rowan, 'history-of-somebody-given-it')
  await history(rowan).getByRole('button', { name: 'Close history' }).click()

  await pick(first, 'Person', 'Wren Cole')
  await dialog(first).getByRole('button', { name: 'Share' }).click()
  await expect(dialog(first).getByRole('button', { name: 'Wren Cole: Can edit' })).toBeVisible()
  // Once added, the picker is back to asking for a person.
  await expect(dialog(first).getByRole('combobox', { name: 'Person' })).toContainText('Choose a person')
  await expect(dialog(first).getByRole('button', { name: 'Share' })).toBeDisabled()
  await shot(first, 'two-people')

  await dialog(first).getByRole('button', { name: 'Rowan Hale: Can read' }).click()
  await shot(first, 'right-menu')
  await first.getByRole('menuitemradio', { name: 'Can edit' }).click()
  await expect(dialog(first).getByRole('button', { name: 'Rowan Hale: Can edit' })).toBeVisible()
  await expect(line(rowan)).toContainText('You can read and edit it')
  await expect(line(first)).toContainText('Wren Cole')

  await dialog(first).getByRole('button', { name: 'Rowan Hale: Can edit' }).click()
  await first.getByRole('menuitem', { name: 'Remove' }).click()
  await expect(dialog(first).getByRole('button', { name: /^Rowan Hale:/ })).toHaveCount(0)
  await expect(line(first)).not.toContainText('Rowan Hale')
  // A member's tab of it closes with their access, and its words go with it.
  await expect(rowan.locator('[data-note-tab]')).toHaveCount(0, { timeout: 5_000 })
  await expect(rowan.getByText('Stalls along the green.')).toHaveCount(0)

  // A refusal is said in the dialog, naming whoever was picked.
  await first.route('**/api/human-notes/*/people/*', (route) => route.fulfill({ status: 404, json: { error: 'There is no such person' } }))
  await pick(first, 'Person', 'Rowan Hale')
  await dialog(first).getByRole('button', { name: 'Share' }).click()
  await expect(dialog(first).getByRole('alert')).toHaveText("This note can't be shared with Rowan Hale.")
  await shot(first, 'refused')

  // A note that holds a custom app has one line more.
  await first.unroute('**/api/human-notes/*/people/*')
  await first.keyboard.press('Escape')
  await expect(dialog(first)).toHaveCount(0)
  await tabOf(first).getByText('Stalls along the green.').click()
  // The editor learns where the caret is a moment after the browser does.
  for (const key of ['End', 'Enter']) {
    await first.waitForTimeout(150)
    await first.keyboard.press(key)
  }
  await first.waitForTimeout(150)
  await first.keyboard.type('/seed')
  await expect(first.locator('.slash-menu').getByText('Seed box', { exact: true })).toBeVisible()
  await first.keyboard.press('Enter')
  await expect(tabOf(first).locator('note-app')).toHaveCount(1)
  await expect(tabOf(first).locator('[data-note-saving]')).toHaveText('Saved')
  await tabOf(first).getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog(first)).toContainText("They can also tell which apps are in it, even ones they can't open.")
  await shot(first, 'apps')

  // With everybody on the note there is nobody to pick, and one line says so.
  for (const name of ['Rowan Hale', 'Jude Park']) {
    await pick(first, 'Person', name)
    await dialog(first).getByRole('button', { name: 'Share' }).click()
    await expect(dialog(first).getByRole('button', { name: `${name}: Can edit` })).toBeVisible()
  }
  await expect(dialog(first)).toContainText('There is nobody else to share with.')
  await expect(dialog(first).getByRole('combobox')).toHaveCount(0)
  await expect(dialog(first).getByRole('button', { name: 'Share' })).toHaveCount(0)
  await shot(first, 'nobody-else')
  await dialog(first).getByRole('button', { name: 'Jude Park: Can edit' }).click()
  await first.getByRole('menuitem', { name: 'Remove' }).click()
  await expect(dialog(first).getByRole('combobox', { name: 'Person' })).toBeVisible()

  // Two of one name: the gateway sends what tells them apart, which for an owner is the email.
  await first.keyboard.press('Escape')
  await expect(dialog(first)).toHaveCount(0)
  await invited(browser, paired, 'Sam Reed', 'member', 'sam.reed')
  await invited(browser, paired, 'Sam Reed', 'member', 's.reed')
  await tabOf(first).getByRole('button', { name: 'Share', exact: true }).click()
  await dialog(first).getByRole('combobox', { name: 'Person' }).click()
  await expect(first.getByRole('option', { name: /sam\.reed@example\.test/ })).toBeVisible()
  await expect(first.getByRole('option', { name: /s\.reed@example\.test/ })).toBeVisible()
  await shot(first, 'same-names')
  await first.getByRole('option', { name: /sam\.reed@example\.test/ }).click()
  await dialog(first).getByRole('button', { name: 'Share' }).click()
  await expect(dialog(first).getByRole('button', { name: 'Sam Reed, sam.reed@example.test: Can edit' })).toBeVisible()
  await shot(first, 'same-names-rows')

  // On a phone it is in the note's one menu.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browser.browserType().name() === 'chromium', serviceWorkers: 'block', storageState: await first.context().storageState() })
  const small = await phone.newPage()
  await small.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), THEME)
  await small.goto(address, { waitUntil: 'networkidle' })
  await expect(tabOf(small)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await expect(tabOf(small).getByRole('button', { name: 'Share', exact: true })).toHaveCount(0)
  await tabOf(small).getByRole('button', { name: 'More', exact: true }).tap()
  await expect(small.getByRole('menuitem').filter({ hasText: /Share|canvas|History/ })).toHaveText(['Share…', 'Show as canvas', 'History'])
  await shot(small, 'phone-menu')
  await small.getByRole('menuitem', { name: 'Share…' }).tap()
  await expect(dialog(small).getByRole('button', { name: 'Wren Cole: Can edit' })).toBeVisible()
  await expect(dialog(small).getByRole('combobox', { name: 'Person' })).toBeFocused()
  await expect(small.getByRole('listbox')).toHaveCount(0)
  await shot(small, 'phone')
  await dialog(small).getByRole('combobox', { name: 'Person' }).tap()
  await expect(small.getByRole('option').first()).toBeVisible()
  await shot(small, 'phone-people-list')
  await phone.close()
})
