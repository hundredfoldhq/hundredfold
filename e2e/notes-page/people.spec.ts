// One canvas with two people and an agent on it, on a real gateway that asks who is there: the person who paired their
// browser, a board member they share the note with, and an agent writing through its own tools. Every word is made up.
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, newOwnNote } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'
import { invited, owner, restart } from './two-people'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const bar = (page: Page) => tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })

test.beforeAll(() => restart(true))
test.afterAll(() => restart(false))

async function canvas(page: Page): Promise<void> {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar(page)).toBeVisible()
  await page.waitForTimeout(1500)
}

/** What is on the canvas as this browser holds it: each element's kind and place, and the cards' words. */
const held = (page: Page) => page.evaluate(() => {
  type Element = { id: string; type: string; xywh?: string }
  const { store } = (document.querySelector('[data-note-tab] editor-host') as unknown as { std: { store: { getModelsByFlavour(flavour: string): unknown[] } } }).std
  const surface = store.getModelsByFlavour('affine:surface')[0] as { elementModels: Element[] }
  return {
    things: surface.elementModels.map((one) => `${one.type} ${one.type === 'shape' ? one.xywh : ''}`).sort(),
    words: (store.getModelsByFlavour('affine:paragraph') as Array<{ props: { text: { toString(): string } } }>).map((one) => one.props.text.toString()),
  }
})

async function draw(page: Page, tool: 'Shape' | 'Arrow', from: [number, number], to: [number, number]): Promise<void> {
  await bar(page).getByRole('button', { name: tool }).click()
  await page.keyboard.press('Escape')
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 8 })
  await page.mouse.up()
}

test('two people and an agent work on one canvas', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await owner(browser)
  await first.goto('/', { waitUntil: 'networkidle' })
  const listed = (await (await first.request.get('/api/sessions')).json()) as { sessions?: Array<{ id: string }> } | Array<{ id: string }>
  const chat = (Array.isArray(listed) ? listed : listed.sessions!)[0]!.id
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
  const note = address.split('/').at(-1)!

  const second = { page: await invited(browser, first, 'Ivy Marsh', 'member') }
  await tabOf(first).getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = first.getByRole('dialog', { name: 'Share this note' })
  await dialog.getByRole('combobox', { name: 'Person' }).click()
  await first.getByRole('option', { name: 'Ivy Marsh' }).click()
  await dialog.getByRole('button', { name: 'Share' }).click()
  await expect(dialog.getByRole('button', { name: 'Ivy Marsh: Can edit' })).toBeVisible()
  await first.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await second.page.goto('/', { waitUntil: 'networkidle' })
  await second.page.goto(address, { waitUntil: 'networkidle' })
  await canvas(second.page)
  await canvas(first)
  const same = async () => {
    await expect.poll(async () => JSON.stringify(await held(second.page))).toBe(JSON.stringify(await held(first)))
  }

  // A member's app lays its screen out differently, so one spot of the canvas is elsewhere on each of theirs.
  const middle = async (page: Page) => {
    const box = (await tabOf(page).locator('affine-edgeless-root').boundingBox())!
    return [box.x + box.width / 2, box.y + box.height / 2] as const
  }
  const [mine, hers] = [await middle(first), await middle(second.page)]
  const theirs = (x: number, y: number): [number, number] => [x + hers[0] - mine[0], y + hers[1] - mine[1]]

  // Each draws, and the other sees it. Then one joins the other's shape to their own, and the other moves one.
  await draw(first, 'Shape', [500, 520], [620, 600])
  await same()
  await draw(second.page, 'Shape', theirs(900, 520), theirs(1020, 600))
  await expect.poll(async () => (await held(first)).things.length).toBe(2)
  await draw(first, 'Arrow', [620, 560], [900, 560])
  await expect.poll(async () => (await held(second.page)).things.filter((one) => one.startsWith('connector')).length).toBe(1)
  await second.page.waitForTimeout(700)
  const before = (await held(first)).things
  // The arrow is still selected where it was drawn: its end is followed there when the other moves what it is joined to.
  const end = tabOf(first).locator('.line-end')
  const endWas = (await end.boundingBox())!.y
  await bar(second.page).getByRole('button', { name: 'Select' }).click()
  await second.page.mouse.move(...theirs(900, 580))
  await second.page.mouse.down()
  await second.page.mouse.move(...theirs(900, 700), { steps: 8 })
  await second.page.mouse.up()
  await expect.poll(async () => (await held(first)).things).not.toEqual(before)
  await same()
  await expect.poll(async () => (await end.boundingBox())!.y - endWas).toBeGreaterThan(40)

  // The agent adds a line to the card, and both see it, marked as its own.
  const agent = noteTools(chat)
  await agent.start()
  const read = await agent.call('read_note', { path: `people/${note}.md` })
  expect(read.refused, read.text).toBe(false)
  const saved = await agent.call('update_note', { path: `people/${note}.md`, expectedRevision: JSON.parse(read.text).note.revision, append: 'Tombola by the gate.' })
  expect(saved.refused, saved.text).toBe(false)
  for (const page of [first, second.page]) {
    await expect(tabOf(page).locator('affine-edgeless-note')).toContainText('Tombola by the gate.')
    await expect(tabOf(page).locator('[data-note-agent-notice]')).toContainText('changed 1 line')
    // One line on a wide screen, so that it covers no more of the canvas than it must.
    expect((await tabOf(page).locator('[data-note-agent-notice]').boundingBox())!.height).toBeLessThan(56)
  }
  await same()
  if (SHOTS) {
    await first.screenshot({ path: `${SHOTS}/two-people-owner-${THEME}.png` })
    await second.page.screenshot({ path: `${SHOTS}/two-people-invited-${THEME}.png` })
  }

  // Undo takes back what this person did, and nothing the other or the agent did.
  const all = await held(first)
  await bar(first).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => (await held(second.page)).things.length).toBe(all.things.length - 1)
  expect((await held(second.page)).words).toEqual(all.words)
  await same()

  agent.stop()
  await second.page.context().close()
  await first.context().close()
})
