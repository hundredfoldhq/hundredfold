// A person's note on a real gateway, both halves: made from the sidebar, written, closed and opened again, written from two
// windows, written while the gateway is stopped, and locked. Every word is made up.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, open, sidebar } from '../notes-tabs/notes-app'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'

/** Stops or starts the sandbox's gateway, as scripts/verify-notes-page.sh does. */
function gateway(command: 'stop' | 'start'): void {
  const home = process.env.HUNDREDFOLD_VERIFY_HOME!
  execFileSync(path.resolve('scripts/hundredfold-sandbox.sh'), [command, 'notes-page-verification'], {
    env: { ...process.env, HOME: path.dirname(home), HUNDREDFOLD_REPO: path.resolve('.') },
    stdio: 'pipe',
  })
}

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const saving = (page: Page) => tabOf(page).locator('[data-note-saving]')
const words = (page: Page) => tabOf(page).locator('affine-page-root')

async function ready(page: Page) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
}

/** A line of its own, after the words whose end is clicked. */
async function addLine(page: Page, after: string, text: string) {
  await words(page).getByText(after).click()
  await page.keyboard.press('End')
  // The editor learns where the caret went a moment after the browser moves it, and no person types Enter sooner.
  await page.waitForTimeout(100)
  await page.keyboard.press('Enter')
  await page.keyboard.type(text)
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${THEME}-${page.viewportSize()!.width}.png` })
}

test('a note is made, written, reopened, written from two windows and kept through a restart', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await ready(page)
  const title = tabOf(page).getByRole('textbox', { name: 'Title' })
  await title.click()
  await page.keyboard.type('Allotment rota')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Water the beans on Monday.')
  await expect(saving(page)).toHaveText('Saved')
  const address = new URL(page.url()).pathname

  // Closed, and opened again from the sidebar.
  await page.getByRole('tab', { name: 'Allotment rota' }).locator('xpath=following-sibling::button').click()
  await expect(page.locator(`[data-note-tab]`)).toHaveCount(0)
  await intoNotes(page)
  await sidebar(page).getByRole('link', { name: /Allotment rota/ }).click()
  await ready(page)
  await expect(words(page)).toContainText('Water the beans on Monday.')

  // Two windows at once.
  const second = await open(browser, { person: true })
  await second.page.goto(address, { waitUntil: 'networkidle' })
  await ready(second.page)
  await addLine(page, 'Water the beans on Monday.', 'Lift the leeks.')
  await expect(words(second.page)).toContainText('Lift the leeks.')
  await addLine(second.page, 'Lift the leeks.', 'Net the brassicas.')
  await expect(words(page)).toContainText('Net the brassicas.')
  await expect(saving(page)).toHaveText('Saved')
  await expect(saving(second.page)).toHaveText('Saved')
  await shot(page, 'real')
  await second.context.close()

  // The gateway goes while this is being typed, and comes back.
  await addLine(page, 'Net the brassicas.', 'Turn the ')
  gateway('stop')
  await page.keyboard.type('compost heap.')
  await expect(tabOf(page)).toContainText('What you type is kept here')
  gateway('start')
  await expect(saving(page)).toHaveText('Saved', { timeout: 60_000 })
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(words(page)).toContainText('Turn the compost heap.')
  for (const line of ['Water the beans on Monday.', 'Lift the leeks.', 'Net the brassicas.']) await expect(words(page)).toContainText(line)

  // A lock holds agents to reading. The person still writes.
  const id = address.split('/').at(-1)!
  const locked = await page.evaluate(async (id) => (await fetch(`/api/human-notes/${id}/access`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ locked: true }) })).status, id)
  expect(locked).toBe(200)
  await addLine(page, 'Turn the compost heap.', 'Order straw.')
  await expect(saving(page)).toHaveText('Saved')
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(words(page)).toContainText('Order straw.')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await shot(page, 'real')
  expect(first.errors).toEqual([])
  await first.context.close()
})
