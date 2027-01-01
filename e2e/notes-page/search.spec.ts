// Finding a person's note on a real gateway: a word that is only on a card of its canvas, from the Notes search box, from
// the command palette and by an agent; a result opening at its line; and no title kept by the browser. Every word is made up.
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, open, sidebar } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const TITLE = 'Regatta plan'

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const field = (page: Page) => page.getByPlaceholder('Search Todos, chats, notes')
const stored = (page: Page) => page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage) + location.href)

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${THEME}-${page.viewportSize()!.width}.png` })
}

/** The first Escape clears the words and the next closes it; with no words, one does. */
async function closePalette(page: Page) {
  if (await field(page).inputValue()) await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(field(page)).toHaveCount(0)
}

async function palette(page: Page, words: string) {
  await page.keyboard.press('Control+k')
  await expect(field(page)).toBeVisible()
  await field(page).fill(words)
}

const send = (page: Page, method: string, url: string, body?: unknown) => page.evaluate(async ({ method, url, body }) => {
  const reply = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  if (!reply.ok) throw new Error(`${method} ${url}: ${reply.status}`)
  return reply.json()
}, { method, url, body })

/** The line is on the screen, which it is not when the note opens at its top. */
async function opensAt(page: Page, line: string) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await expect(tabOf(page).locator('affine-page-root').getByText(line)).toBeInViewport()
}

test('a word on a canvas card is found from all three places, and a result opens at its line', async ({ browser }) => {
  test.setTimeout(240_000)
  const { page, chat, context, errors } = await open(browser, { person: true })
  const id: string = (await send(page, 'POST', '/api/human-notes', { title: TITLE })).note.id
  const path = `people/${id}.md`

  const agent = noteTools(chat)
  await agent.start()
  const read = await agent.call('read_note', { path })
  expect(read.refused, read.text).toBe(false)
  const filler = Array.from({ length: 60 }, (_, line) => `Tide ${line + 1} is as the table says.`).join('\n\n')
  const saved = await agent.call('update_note', {
    path, expectedRevision: JSON.parse(read.text).note.revision,
    append: `Meet at the jetty.\n\n${filler}\n\nPack the thermos flask.\n\n\`\`\`canvas\ncard a1: Borrow the marzipan buoys\n\`\`\``,
  })
  expect(saved.refused, saved.text).toBe(false)

  // The Notes search box.
  await intoNotes(page)
  const box = sidebar(page).getByRole('searchbox', { name: 'Search all notes' })
  await box.fill('marzip')
  const found = sidebar(page).getByRole('link', { name: new RegExp(TITLE) })
  await expect(found.locator('[data-note-snippet] mark')).toHaveText('marzip')
  await shot(page, 'search-box')

  // The command palette.
  await palette(page, 'marzip')
  const result = page.getByTestId(`search-row-note:${id}`)
  await expect(result).toContainText('Your note')
  await shot(page, 'search-palette')
  await closePalette(page)

  // An agent that asks for people's notes.
  const asked = await agent.call('search_knowledge', { query: 'people: marzipan' })
  expect(asked.refused, asked.text).toBe(false)
  expect(asked.text).toContain(path)
  agent.stop()

  // A result opens at its line, from the palette and from the search box.
  await palette(page, 'thermos')
  await page.getByTestId(`search-row-note:${id}`).click()
  await opensAt(page, 'Pack the thermos flask.')
  await shot(page, 'search-opened')
  await page.reload({ waitUntil: 'networkidle' })
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await intoNotes(page)
  await tabOf(page).locator('affine-page-root').getByText('Meet at the jetty.').scrollIntoViewIfNeeded()
  await box.fill('thermos')
  await found.click()
  await opensAt(page, 'Pack the thermos flask.')

  // The browser keeps the address and no title, and the palette asks for the title.
  expect(await stored(page)).not.toContain(TITLE)
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('option', { name: new RegExp(TITLE) })).toBeVisible()
  await closePalette(page)

  await send(page, 'DELETE', `/api/human-notes/${id}`)
  await page.reload({ waitUntil: 'networkidle' })
  await page.keyboard.press('Control+k')
  await expect(field(page)).toBeVisible()
  await expect(page.getByRole('option', { name: new RegExp(TITLE) })).toHaveCount(0)
  expect(await stored(page)).not.toContain(TITLE)

  expect(errors).toEqual([])
  await context.close()
})
