/**
 * The Notes list, overview and an agent note's file (spec 025, contracts/screens.md "The sidebar", "The overview", "An
 * agent note"). People's notes come from a stand-in: the gateway has no route for them yet. Every note and name is made up.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DESKTOP, PHONE, alpha, intoNotes, open, row, seedNotes, shown, sidebar, tab, tabsOf, writeNote } from './notes-app'

test.beforeEach(seedNotes)

const PEOPLE = [
  { id: 'sample1', title: 'Garden plan', folder: 'Home', updatedAt: '2026-01-03T00:00:00.000Z', preview: 'Beans by the south wall.', hasCanvas: true, role: 'owner' },
  { id: 'sample2', title: 'Reading list', folder: '', updatedAt: '2026-01-02T00:00:00.000Z', preview: 'For a quiet hour.', hasCanvas: false, role: 'owner', locked: true },
  { id: 'sample3', title: 'Boat shed rota', folder: '', updatedAt: '2026-01-01T00:00:00.000Z', preview: 'Who opens up.', hasCanvas: false, role: 'viewer', owner: { id: 'u1', name: 'Ada Fox' } },
]

/** The stand-in for a route the gateway does not have yet, then the app read again with it. */
async function withPeople(page: Page): Promise<void> {
  await page.route('**/api/human-notes', (route) => route.fulfill({ json: { notes: PEOPLE } }))
  await page.reload({ waitUntil: 'networkidle' })
  await intoNotes(page)
}

const filter = (page: Page, name: string) => sidebar(page).getByRole('radio', { name })
const fold = (page: Page, name: string | RegExp) => sidebar(page).getByRole('button', { name, exact: typeof name === 'string' })
const overview = (page: Page) => page.locator('[data-notes-overview]')
const cards = (page: Page) => overview(page).locator('[data-note-card]')
const fileRows = (page: Page) => overview(page).locator('tbody tr')

test.describe('an agent note\'s file while a save fails', () => {
  for (const [where, viewport] of [['a phone', PHONE], ['the desktop', DESKTOP]] as const) {
    test(`is still edited on ${where}: the message takes room of its own`, async ({ browser }) => {
      const { context, page } = await open(browser, { viewport, at: '/notes/all/n/product/alpha' })
      await page.route('**/api/notes', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'no' } }) : route.fallback()))
      const edit = page.getByRole('button', { name: 'Edit Markdown' })

      await edit.click()
      await page.getByRole('textbox', { name: 'Note body' }).fill('Words that do not arrive.')
      await page.getByRole('textbox', { name: 'Note body' }).press('Escape')
      const banner = page.getByRole('alert', { name: 'Note save paused' })
      await expect(banner).toBeVisible()

      const said = (await banner.boundingBox())!
      const button = (await edit.boundingBox())!
      expect(said.y + said.height).toBeLessThanOrEqual(button.y)
      await edit.click()
      await expect(page.getByRole('textbox', { name: 'Note body' })).toHaveValue('Words that do not arrive.')
      await context.close()
    })
  }
})

test.describe('the one list', () => {
  test('holds the reader\'s own, shared and agents\' notes; folders open in place and stay as left', async ({ browser }) => {
    const { context, page, errors } = await open(browser, { unfolded: false })
    await withPeople(page)

    await expect(sidebar(page).getByRole('region')).toHaveCount(3)
    await expect(row(page, 'Garden plan')).toBeVisible()
    await expect(row(page, 'Boat shed rota')).toBeVisible()
    await expect(fold(page, /^Agents’ notes/)).toHaveAttribute('aria-expanded', 'false')
    await expect(fold(page, /^Agents’ notes/)).toContainText('3')
    await expect(row(page, 'Harvest calendar')).toHaveCount(0)

    await fold(page, /^Agents’ notes/).click()
    await fold(page, 'product').press('Enter')
    await expect(row(page, 'Harvest calendar')).toBeVisible()
    await page.reload({ waitUntil: 'networkidle' })
    await intoNotes(page)
    await expect(row(page, 'Harvest calendar')).toBeVisible()
    await expect(row(page, 'Tide tables')).toHaveCount(0)
    expect(errors).toEqual([])
    await context.close()
  })

  test('arrows walk the list, open and fold it, and Enter opens the note', async ({ browser }) => {
    const { context, page, errors } = await open(browser, { unfolded: false })
    await sidebar(page).getByRole('searchbox').focus()

    await page.keyboard.press('ArrowDown')
    await expect(fold(page, /^Agents’ notes/)).toBeFocused()
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowRight']) await page.keyboard.press(key)
    await expect(row(page, 'Harvest calendar').or(row(page, 'Lantern workshop')).and(page.locator(':focus'))).toHaveCount(1)
    const chosen = await page.locator(':focus').getAttribute('data-note-row')
    await page.keyboard.press('Enter')
    await expect(page.locator(`[data-note-file="${chosen}"]`)).toBeVisible()
    // Focus stays in the list, so the arrows carry on: out to the folder, and close it.
    await page.keyboard.press('ArrowLeft')
    await expect(fold(page, 'product')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(fold(page, 'product')).toHaveAttribute('aria-expanded', 'false')
    expect(errors).toEqual([])
    await context.close()
  })

  test('a note that is open is found: its shelf and folder open by themselves, and it is marked', async ({ browser }) => {
    const { context, page } = await open(browser, { unfolded: false, at: '/notes/all/n/research/gamma' })
    await intoNotes(page)

    await expect(row(page, 'Tide tables')).toHaveAttribute('aria-current', 'page')
    await expect(fold(page, 'research')).toHaveAttribute('aria-expanded', 'true')
    await expect(fold(page, 'product')).toHaveAttribute('aria-expanded', 'false')
    await context.close()
  })

  test('the filter shows one kind alone, in the list and the overview, and search covers it and says so', async ({ browser }) => {
    const { context, page } = await open(browser, { unfolded: false, at: '/notes' })
    await intoNotes(page)
    await withPeople(page)

    await expect(cards(page)).toHaveCount(3)
    await expect(fileRows(page)).toHaveCount(3)

    await filter(page, 'Mine').click()
    await expect(sidebar(page).getByRole('link')).toHaveCount(2)
    await expect(cards(page)).toHaveCount(2)
    await expect(fileRows(page)).toHaveCount(0)

    await filter(page, 'Shared').click()
    await expect(sidebar(page).getByRole('link')).toHaveCount(1)
    await expect(cards(page)).toContainText('Ada Fox')

    await filter(page, 'Agents').click()
    await expect(sidebar(page).getByRole('link')).toHaveCount(3)
    await expect(cards(page)).toHaveCount(0)
    await expect(fileRows(page)).toHaveCount(3)

    await sidebar(page).getByRole('searchbox', { name: 'Search agents’ notes' }).fill('lanterns')
    await expect(sidebar(page).getByRole('link')).toHaveCount(1)
    await expect(row(page, 'Lantern workshop')).toBeVisible()
    await context.close()
  })

  test('New note is offered from the Agents filter, and makes a file in the folder last opened', async ({ browser }) => {
    const { context, page } = await open(browser, { unfolded: false })
    await expect(sidebar(page).getByRole('button', { name: 'New note' })).toHaveCount(0)

    await filter(page, 'Agents').click()
    await fold(page, 'research').click()
    await fold(page, 'research').click()
    await sidebar(page).getByRole('button', { name: 'New note' }).click()
    // A new note is empty, so it opens straight in the editor.
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('New Note')
    const made = fs.readdirSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'knowledge', 'research')).filter((name) => name.startsWith('new-note'))
    expect(made).toHaveLength(1)
    fs.rmSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'knowledge', 'research', made[0]!))
    await context.close()
  })
})

test.describe('the overview', () => {
  test('the word Notes shows every note; one picked opens in a tab of its own, and the overview stays', async ({ browser }) => {
    const { context, page, chat } = await open(browser)
    await row(page, 'Harvest calendar').click()
    await sidebar(page).getByRole('button', { name: 'Notes', exact: true }).click()
    await expect(overview(page).getByRole('heading', { level: 1 })).toHaveText('Notes')

    await overview(page).getByRole('link', { name: 'Lantern workshop' }).click()
    await expect(shown(page)).toHaveText('Lantern workshop')
    await expect.poll(async () => (await tabsOf(page)).flat()).toContain('app:notes')
    await expect.poll(async () => (await tabsOf(page)).flat()).toContain(chat)
    await context.close()
  })

  test('agents\' notes are a table of files, the newest first, and five of them among everything', async ({ browser }) => {
    for (const n of [1, 2, 3, 4]) {
      writeNote(`log/day-${n}.md`, `Day ${n}`, 'Swept the yard.')
      // Each a minute newer than the one before, and all newer than the seeded notes.
      const at = new Date(Date.now() + n * 60_000)
      fs.utimesSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'knowledge', `log/day-${n}.md`), at, at)
    }
    const { context, page } = await open(browser, { at: '/notes' })
    await intoNotes(page)

    await expect(fileRows(page)).toHaveCount(5)
    await expect(fileRows(page).first()).toContainText('log/day-4.md')
    await filter(page, 'Agents').click()
    await expect(fileRows(page)).toHaveCount(7)
    fs.rmSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'knowledge', 'log'), { recursive: true })
    await context.close()
  })
})

test.describe('an agent note', () => {
  test('is a frame with the file\'s name and when it changed; Edit Markdown opens the editor, and Done shows the file', async ({ browser }) => {
    const { context, page } = await open(browser)
    await row(page, 'Harvest calendar').click()

    const file = page.getByRole('article', { name: 'product/alpha.md' })
    await expect(file).toContainText('product/alpha.md')
    await expect(file).toContainText('Changed ')
    await expect(page.getByRole('navigation', { name: 'Where this note is' })).toHaveText('Agents’ notes / product')
    await expect(page.getByRole('textbox', { name: 'Note body' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Share|Copy to my notes/ })).toHaveCount(0)

    await file.getByRole('button', { name: 'Edit Markdown' }).click()
    await page.getByRole('textbox', { name: 'Note body' }).fill('Pick the late apples too.')
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(file).toContainText('Pick the late apples too.')
    await expect(tab(page, alpha)).toBeVisible()
    await expect.poll(() => fs.readFileSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'knowledge', 'product/alpha.md'), 'utf-8')).toContain('Pick the late apples too.')

    await page.getByRole('button', { name: 'More' }).press('Enter')
    await expect(page.getByRole('menuitem', { name: 'Copy file path' })).toBeVisible()
    await context.close()
  })
})

test('on a phone the list fills the screen, filter included, and there is no sidebar', async ({ browser }) => {
  const { context, page, errors } = await open(browser, { viewport: PHONE, at: '/notes', unfolded: false })
  await page.route('**/api/human-notes', (route) => route.fulfill({ json: { notes: PEOPLE } }))
  await page.reload({ waitUntil: 'networkidle' })

  await expect(page.getByRole('radiogroup', { name: 'Show' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Garden plan/ })).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'Notes' })).toHaveCount(0)
  await page.getByRole('radio', { name: 'Agents' }).click()
  // Alone, agents' folders are open to begin with.
  await expect(page.getByRole('button', { name: 'product', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('link', { name: /Harvest calendar/ }).click()
  await expect(page.getByRole('article', { name: 'product/alpha.md' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to Notes' }).click()
  await expect(page.getByRole('link', { name: /Harvest calendar/ })).toBeVisible()
  expect(errors).toEqual([])
  await context.close()
})
