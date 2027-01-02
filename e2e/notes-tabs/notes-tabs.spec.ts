/**
 * Notes as tabs (spec 025, contracts/screens.md "Tabs"): a test for each line of that table, by mouse and, where the
 * app has a key for it, by keyboard. Run against a throwaway sandbox by scripts/verify-notes-tabs.sh. Every note and
 * name is made up.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { NOTES, PHONE, alpha, beta, gamma, cell, drag, groups, open, pane, row, seedNotes, seedPeople, shown, strip, tab, tabsOf } from './notes-app'

test.beforeEach(seedNotes)

test.describe('the Tabs table', () => {
  test('a click previews a note in italics; the next takes its place, and never a chat\'s (mouse)', async ({ browser }) => {
    const { context, page, chat, errors } = await open(browser)

    await row(page, 'Harvest calendar').click()
    await expect(tab(page, alpha)).toContainText('Harvest calendar')
    await expect(cell(page, alpha)).toHaveAttribute('data-preview', 'true')
    await expect(tab(page, alpha).locator('[data-pane-tab-title]')).toHaveCSS('font-style', 'italic')
    await expect(shown(page)).toHaveText('Harvest calendar')

    await row(page, 'Lantern workshop').click()
    await expect(tab(page, beta)).toContainText('Lantern workshop')
    await expect(tab(page, alpha)).toHaveCount(0)
    await expect.poll(() => tabsOf(page)).toEqual([[chat, beta]])
    expect((await groups(page))[0]).toMatchObject({ previewTab: chat, previewNote: beta })
    expect(errors).toEqual([])
    await context.close()
  })

  test('a note opened from its row by keyboard previews the same way (keyboard)', async ({ browser }) => {
    const { context, page, chat } = await open(browser)

    await row(page, 'Harvest calendar').focus()
    await page.keyboard.press('Enter')
    await expect(cell(page, alpha)).toHaveAttribute('data-preview', 'true')
    await row(page, 'Tide tables').focus()
    await page.keyboard.press('Enter')
    await expect(cell(page, gamma)).toHaveAttribute('data-preview', 'true')
    await expect.poll(() => tabsOf(page)).toEqual([[chat, gamma]])
    await context.close()
  })

  test('double-clicking its tab keeps a note (mouse)', async ({ browser }) => {
    const { context, page, chat } = await open(browser)

    await row(page, 'Harvest calendar').click()
    await tab(page, alpha).dblclick()
    await expect(cell(page, alpha)).not.toHaveAttribute('data-preview', 'true')
    await row(page, 'Lantern workshop').click()
    await expect.poll(() => tabsOf(page)).toEqual([[chat, alpha, beta]])
    await context.close()
  })

  test('typing in a note keeps it (keyboard)', async ({ browser }) => {
    const { context, page, chat } = await open(browser)

    await row(page, 'Lantern workshop').click()
    await page.getByRole('button', { name: 'Edit Markdown' }).click()
    await page.getByRole('textbox', { name: 'Note title' }).click()
    await page.keyboard.press('End')
    await expect(cell(page, beta)).toHaveAttribute('data-preview', 'true')
    await page.keyboard.type(' two')
    await expect(cell(page, beta)).not.toHaveAttribute('data-preview', 'true')
    // Renaming renames the tab and the row together, once the save lands.
    await expect(tab(page, beta)).toContainText('Lantern workshop two')
    await expect(row(page, 'Lantern workshop two')).toBeVisible()
    await row(page, 'Harvest calendar').click()
    await expect.poll(() => tabsOf(page)).toEqual([[chat, beta, alpha]])
    await context.close()
  })

  test('dragged to a row of tabs, a note opens there, kept (mouse)', async ({ browser }) => {
    const { context, page, chat } = await open(browser)
    const group = (await groups(page))[0]!.id

    await drag(page, row(page, 'Tide tables'), strip(page, group), { x: 0.9, y: 0.5 })
    await expect(tab(page, gamma)).toContainText('Tide tables')
    await expect(cell(page, gamma)).not.toHaveAttribute('data-preview', 'true')
    await expect.poll(() => tabsOf(page)).toEqual([[chat, gamma]])
    await context.close()
  })

  test('dragged to the edge of a pane, a note opens beside what is there; two notes sit side by side (mouse)', async ({ browser }) => {
    const { context, page, chat } = await open(browser)

    await drag(page, row(page, 'Harvest calendar'), pane(page, chat), { x: 0.92, y: 0.4 })
    await expect.poll(() => tabsOf(page)).toEqual([[chat], [alpha]])
    await expect(page.locator(`[data-chat-pane-session="${chat}"]`)).toBeVisible()
    await expect(page.locator('[data-doc-pane-kind="note"]')).toHaveCount(1)

    // The chat's pane now shows a note too: two notes side by side.
    await drag(page, row(page, 'Lantern workshop'), strip(page, (await groups(page))[0]!.id), { x: 0.9, y: 0.5 })
    await expect(page.locator('[data-note-tab]')).toHaveCount(2)
    await context.close()
  })

  test('a note that is open is shown when clicked, and moved when dragged: one tab each (mouse)', async ({ browser }) => {
    const { context, page, chat } = await open(browser)
    await drag(page, row(page, 'Harvest calendar'), pane(page, chat), { x: 0.92, y: 0.4 })
    await expect.poll(() => tabsOf(page)).toEqual([[chat], [alpha]])

    await row(page, 'Harvest calendar').click()
    await expect.poll(() => tabsOf(page)).toEqual([[chat], [alpha]])
    await expect(tab(page, alpha)).toHaveAttribute('aria-selected', 'true')

    await drag(page, row(page, 'Harvest calendar'), strip(page, (await groups(page))[0]!.id), { x: 0.9, y: 0.5 })
    await expect.poll(() => tabsOf(page)).toEqual([[chat, alpha]])
    await expect(tab(page, alpha)).toHaveCount(1)
    await context.close()
  })

  test('arrows move between tabs and reorder them; a note opened again is shown, not added (keyboard)', async ({ browser }) => {
    const { context, page, chat } = await open(browser)
    await row(page, 'Harvest calendar').click()
    await tab(page, alpha).dblclick()
    await row(page, 'Lantern workshop').click()

    await tab(page, beta).focus()
    await page.keyboard.press('ArrowLeft')
    await expect(tab(page, alpha)).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Alt+ArrowRight')
    await expect.poll(() => tabsOf(page)).toEqual([[chat, beta, alpha]])
    await row(page, 'Lantern workshop').focus()
    await page.keyboard.press('Enter')
    await expect(tab(page, beta)).toHaveAttribute('aria-selected', 'true')
    await expect.poll(() => tabsOf(page)).toEqual([[chat, beta, alpha]])
    await context.close()
  })

  test('a reload brings back the same tabs in the same places, pinned and preview as they were', async ({ browser }) => {
    const { context, page, chat } = await open(browser)
    await drag(page, row(page, 'Harvest calendar'), pane(page, chat), { x: 0.92, y: 0.4 })
    await expect.poll(() => tabsOf(page)).toEqual([[chat], [alpha]])
    await tab(page, alpha).focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Pin tab' }).press('Enter')
    await expect(cell(page, alpha)).toHaveAttribute('data-pinned', 'true')
    await row(page, 'Lantern workshop').click()
    await expect.poll(async () => (await groups(page)).flatMap((group) => group.tabs).sort()).toEqual([alpha, beta, chat].sort())
    const before = await groups(page)

    await page.reload({ waitUntil: 'networkidle' })
    await expect(tab(page, alpha)).toContainText('Harvest calendar')
    await expect(tab(page, beta)).toContainText('Lantern workshop')
    await expect(cell(page, alpha)).toHaveAttribute('data-pinned', 'true')
    await expect(cell(page, beta)).toHaveAttribute('data-preview', 'true')
    expect((await groups(page)).map((group) => group.tabs)).toEqual(before.map((group) => group.tabs))
    await context.close()
  })

  test('a tab closes and is brought back: by keyboard, and by the middle button', async ({ browser }) => {
    const { context, page, chat } = await open(browser)
    await row(page, 'Harvest calendar').click()
    await tab(page, alpha).focus()
    await page.keyboard.press('Delete')
    await expect(tab(page, alpha)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+k')
    // Letters typed before the palette's field has the focus are lost.
    await expect(page.getByRole('dialog').getByRole('textbox')).toBeFocused()
    await page.keyboard.type('Reopen Closed Tab')
    // The palette is still searching as the words go in: Enter before the command is the chosen row does nothing.
    await expect(page.getByRole('option', { name: /Reopen Closed Tab/ })).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect(tab(page, alpha)).toContainText('Harvest calendar')
    await tab(page, alpha).click({ button: 'middle' })
    await expect.poll(() => tabsOf(page)).toEqual([[chat]])
    await context.close()
  })
})

test.describe('what a tab is called and what is kept', () => {
  test('a note the reader has lost shows "Note" and says that it is not available', async ({ browser }) => {
    const { context, page } = await open(browser)
    await row(page, 'Tide tables').click()
    await expect(tab(page, gamma)).toContainText('Tide tables')

    fs.rmSync(path.join(process.env.HUNDREDFOLD_VERIFY_HOME!, 'knowledge', NOTES[2]!.file))
    await page.reload({ waitUntil: 'networkidle' })
    await expect(tab(page, gamma)).toContainText('Note')
    await expect(tab(page, gamma)).not.toContainText('Tide tables')
    await expect(page.getByText('This note is not available.')).toBeVisible()
    await context.close()
  })

  test('the browser stores a note\'s address, and never its title or text', async ({ browser }) => {
    const { context, page, chat } = await open(browser)
    for (const [index, note] of NOTES.entries()) {
      await row(page, note.title).click()
      await tab(page, [alpha, beta, gamma][index]!).dblclick()
    }
    await drag(page, row(page, NOTES[0]!.title), pane(page, chat), { x: 0.92, y: 0.4 })
    await page.reload({ waitUntil: 'networkidle' })
    await expect(tab(page, alpha)).toContainText(NOTES[0]!.title)

    const stored = await page.evaluate(async () => {
      const entries = (store: Storage) => Object.keys(store).map((key) => `${key}=${store.getItem(key)}`)
      const databases = await indexedDB.databases?.() ?? []
      const rows: string[] = []
      for (const { name } of databases) {
        const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open(name!); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
        for (const store of Array.from(db.objectStoreNames)) {
          const values = await new Promise<unknown[]>((resolve) => { const request = db.transaction(store).objectStore(store).getAll(); request.onsuccess = () => resolve(request.result) })
          rows.push(`${name}/${store}=${JSON.stringify(values)}`)
        }
        db.close()
      }
      return [...entries(localStorage), ...entries(sessionStorage), ...rows, document.cookie].join('\n')
    })
    expect(stored).toContain(alpha)
    for (const note of NOTES) {
      expect(stored).not.toContain(note.title)
      expect(stored).not.toContain(note.body)
    }
    await context.close()
  })

  for (const address of ['/notes/n/product/alpha', '/notes/all/n/product/alpha', '/notes/f/product/n/product/alpha']) {
    test(`the old link ${address} opens the note's tab`, async ({ browser }) => {
      const { context, page } = await open(browser, { at: address })
      await expect(tab(page, alpha)).toContainText('Harvest calendar')
      await expect(shown(page)).toHaveText('Harvest calendar')
      await context.close()
    })
  }

  test('a person\'s note link opens its tab, with the canvas icon, and a plain "not available" page', async ({ browser }) => {
    const { context, page } = await open(browser)
    // The stand-in for a route the gateway does not have yet.
    await page.route('**/api/human-notes', (route) => route.fulfill({
      json: { notes: [{ id: 'sample1', title: 'Garden plan', folder: '', updatedAt: '2026-01-02T00:00:00.000Z', preview: '', hasCanvas: true, role: 'owner' }] },
    }))
    await page.goto('/notes/people/sample1', { waitUntil: 'networkidle' })
    await expect(tab(page, 'note:people/sample1')).toContainText('Garden plan')
    await expect(tab(page, 'note:people/sample1').locator('[data-note-icon]')).toHaveAttribute('data-note-icon', 'canvas')
    await expect(page.getByText('This note is not available.')).toBeVisible()
    await context.close()
  })

  test('on a phone a note opens in the row of tabs, can be closed there, and Back returns to the list', async ({ browser }) => {
    const { context, page, errors } = await open(browser, { viewport: PHONE })
    await page.getByRole('link', { name: /Harvest calendar/ }).click()
    await expect(shown(page)).toHaveText('Harvest calendar')
    const strip = page.locator('[data-mobile-session-tabs]')
    await expect(strip.getByRole('tab', { name: /Harvest calendar/ })).toHaveAttribute('aria-selected', 'true')

    await page.getByRole('button', { name: 'Back to Notes' }).click()
    await expect(page.getByRole('link', { name: /Lantern workshop/ })).toBeVisible()
    await page.getByRole('link', { name: /Lantern workshop/ }).click()
    await expect(strip.getByRole('tab', { name: /Lantern workshop/ })).toHaveAttribute('aria-selected', 'true')
    await expect(strip.getByRole('tab', { name: /Harvest calendar/ })).toHaveCount(0)
    await page.locator(`[data-mobile-session-tab-close="${beta}"]`).click()
    await expect(strip.getByRole('tab', { name: /Lantern workshop/ })).toHaveCount(0)
    expect(errors).toEqual([])
    await context.close()
  })

  test('on a phone a note has one menu, with Search at its top, and a chat keeps the header’s', async ({ browser }) => {
    await seedPeople(browser)
    const { context, page, chat, errors } = await open(browser, { viewport: PHONE, person: true })
    const headers = page.getByRole('button', { name: 'More options' }).filter({ visible: true })
    const more = page.locator('[data-shell="sheet"]').getByRole('button', { name: 'More', exact: true })
    const items = page.getByRole('menuitem')
    // A person's note, and an agents' one.
    for (const title of [/Garden plan/, /Harvest calendar/]) {
      await page.goto('/notes', { waitUntil: 'networkidle' })
      await page.getByRole('link', { name: title }).click()
      await expect(more).toBeVisible()
      await expect(headers).toHaveCount(0)
      await more.click()
      await expect(items.nth(0)).toHaveText('Search…')
      await expect(page.getByRole('menuitem', { name: 'Open beside' })).toHaveCount(0)
      await expect(page.getByRole('menu').getByRole('separator').first()).toBeVisible()
      await items.nth(0).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    await page.goto(`/?session=${chat}`, { waitUntil: 'networkidle' })
    await expect(headers).toHaveCount(1)
    expect(errors).toEqual([])
    await context.close()
  })
})
