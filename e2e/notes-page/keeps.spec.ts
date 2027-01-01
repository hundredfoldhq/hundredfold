/** What the page must not lose or let go of while a person is typing. */
import { NOTE_CLOSE } from '@hundredfold/gateway-events'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { PHONE, cell, row } from '../notes-tabs/notes-app'
import { ID, open, standIn, type Gateway } from './notes-page'

const note = (page: Page) => page.locator(`[data-note-tab="${ID}"]`)
const TAB = `note:people/${ID}`
const words = (gateway: Gateway) => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())

async function atTheEnd(browser: Browser) {
  const { context, page, errors } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await note(page).getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  return { context, page, errors, gateway }
}

for (const [how, code] of [['access is taken', NOTE_CLOSE.denied], ['it takes no more writers', NOTE_CLOSE.worn]] as const) {
  test(`a word still being composed is offered when ${how}`, async ({ browser, browserName }) => {
    test.skip(browserName !== 'chromium', 'composing is driven over the Chrome protocol')
    const { context, page, gateway } = await atTheEnd(browser)
    const session = await context.newCDPSession(page)
    await session.send('Input.imeSetComposition', { text: 'unfinished', selectionStart: 10, selectionEnd: 10 })
    gateway.live.end(code)
    gateway.run()
    await expect(page.locator('[data-note-offers]')).toContainText('unfinished')
    await context.close()
  })
}

test('what is typed after a refusal has loaded the note afresh goes into it', async ({ browser }) => {
  const { context, page, gateway } = await atTheEnd(browser)
  gateway.live.refuses = { type: 'refused', why: 'large' }
  await page.keyboard.type('x')
  await expect(page.locator('[data-note-offers]')).toContainText('x')
  await page.waitForTimeout(2500)
  await page.keyboard.type(' keeps typing')
  await expect.poll(() => words(gateway)).toContain('keeps typing')
  await context.close()
})

test('typing one unbroken word keeps the tab', async ({ browser }) => {
  const { context, page } = await open(browser)
  await standIn(page)
  await page.reload({ waitUntil: 'networkidle' })
  await page.goto('/notes', { waitUntil: 'networkidle' })
  await row(page, 'Garden plan').click()
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await expect(cell(page, TAB)).toHaveAttribute('data-preview', 'true')
  await note(page).getByText('Ask about the water butt.').click()
  await page.keyboard.type('wordwithnospace')
  await expect(cell(page, TAB)).not.toHaveAttribute('data-preview', 'true')
  await context.close()
})

test('Enter in the title goes to the words', async ({ browser }) => {
  const { context, page, gateway, errors } = await atTheEnd(browser)
  await page.getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('First. ')
  await expect.poll(() => words(gateway)).toContain('First. Beans go by the south wall.')
  expect(words(gateway)).toContain('"prop:title":"Garden plan"')
  expect(errors).toEqual([])
  await context.close()
})

test('a phone shows a note\'s title once: in the bar only when the large one has scrolled away', async ({ browser }) => {
  const { context, page } = await open(browser, { viewport: PHONE })
  await standIn(page, { markdown: Array.from({ length: 60 }, (_, i) => `Row ${i + 1}.`).join('\n\n') })
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  const bar = page.locator('[data-chat-mobile-header] span', { hasText: 'Garden plan' }).first()
  await expect(bar).toBeHidden()
  await note(page).getByText('Row 60.').scrollIntoViewIfNeeded()
  await expect(bar).toBeVisible()
  await context.close()
})
