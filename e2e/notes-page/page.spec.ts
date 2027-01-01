/** A person's note in its tab, over a stand-in for the gateway's half of it. */
import { expect, test } from '@playwright/test'
import { ID, open, standIn } from './notes-page'

test('shows the words, then the editor, and saves what is typed', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })

  const note = page.locator(`[data-note-tab="${ID}"]`)
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  await expect(note.getByRole('textbox', { name: 'Title' })).toHaveValue('Garden plan')
  await expect(note.locator('[data-note-saving]')).toHaveText('Saved')
  await page.screenshot({ path: '/tmp/lon8198/page.png' })

  await note.getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Soon.')
  await expect(note.locator('[data-note-saving]')).toHaveText('Saved')
  expect(JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())).toContain('Soon.')
  expect(errors).toEqual([])
  await context.close()
})

test('keeps the words where they are when the editor takes their place', async ({ browser }) => {
  const { context, page } = await open(browser)
  await standIn(page)
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  await page.route(/assets\/mount-.*\.js/, async (route) => { await held; await route.continue() })
  await page.goto(`/notes/people/${ID}`)
  const note = page.locator(`[data-note-tab="${ID}"]`)
  const lines = ['Beans go by the south wall.', 'Order seed potatoes', 'Mend the cold frame', 'Later', 'Ask about the water butt.']
  const where = async () => {
    const boxes = [await note.getByRole('textbox', { name: 'Title' }).boundingBox()]
    for (const line of lines) boxes.push(await note.getByText(line, { exact: true }).boundingBox())
    return boxes.map((box) => box!)
  }
  await expect(note.locator('[data-note-words]').getByText(lines[0]!)).toBeVisible()
  const before = await where()
  release()
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  for (const [index, box] of (await where()).entries()) {
    expect(Math.abs(box.x - before[index]!.x)).toBeLessThanOrEqual(4)
    expect(Math.abs(box.y - before[index]!.y)).toBeLessThanOrEqual(4)
  }
  await context.close()
})
