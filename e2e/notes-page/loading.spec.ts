/** What is clicked and typed while the editor is not there yet, or is being put back, is never lost. */
import { expect, test, type Page } from '@playwright/test'
import { ID, open, standIn } from './notes-page'

const note = (page: Page) => page.locator(`[data-note-tab="${ID}"]`)

/** Holds the editor's own code back until `let` is called. */
async function holdEditor(page: Page): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(/\/assets\/mount-[^/]*\.js$/, async (route) => {
    await held
    await route.fallback()
  })
  return release
}

test('a click and words typed while the editor loads go where the click was', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  const release = await holdEditor(page)
  const theme = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
  await context.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), theme)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`)
  await note(page).getByText('Beans go by the south wall.').click()
  await page.keyboard.press('End')
  await expect(note(page).getByText('Getting ready to edit')).toBeVisible()
  await page.keyboard.type(' Early words')
  await expect(page.locator('[data-note-waiting]')).toContainText('Early words')
  const shots = process.env.HUNDREDFOLD_VERIFY_SHOTS
  if (shots) await page.screenshot({ path: `${shots}/loading-${process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'}-1440.png` })
  release()
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await expect(page.locator('[data-note-waiting]')).toHaveCount(0)
  await page.keyboard.type(', then more.')
  await expect.poll(() => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())).toContain('Early words, then more.')
  expect(errors).toEqual([])
  await context.close()
})

test('words typed while the note is loaded afresh are in it or offered, every one', async ({ browser }) => {
  const { context, page } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await note(page).getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  gateway.live.refuses = { type: 'refused', why: 'large' }
  await page.keyboard.type(' Q')
  gateway.live.refuses = undefined
  await page.keyboard.type('uince jelly', { delay: 20 })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await expect(page.locator('[data-note-waiting]')).toHaveCount(0)
  // Where the one ends and the other begins depends on when the refusal landed. Together they are what was typed.
  const everywhere = async () => {
    const offered = (await page.locator('[data-note-offers] li span').allInnerTexts()).join('')
    const noted = /water butt\.([^"]*)/.exec(JSON.stringify(gateway.live.doc.getMap('blocks').toJSON()))?.[1] ?? ''
    return `${offered}${noted}`.replace(/\s/g, '')
  }
  await expect.poll(everywhere).toBe('Quincejelly')
  await context.close()
})
