/**
 * The notes the gateway makes and reads, against the real editor: one made with the editor goes out to Markdown and in
 * again unchanged, one made from Markdown opens with every block shown, and a save reaches a page that has it open.
 */
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
// The gateway's own copy: two copies of Yjs in one process do not work together.
import * as Y from '../../packages/hundredfold/node_modules/yjs'
import { readNote, saveNote, writeNote } from '../../packages/hundredfold/src/notes/human/markdown/index.js'

interface Harness {
  mount(mode?: 'page' | 'canvas'): void
  blocks(): string[]
  state(): number[]
  open(update: number[]): void
  receive(update: number[]): void
}

const files = { fileAddress: (source: string) => `/api/human-notes/n1/files/${source}` }
const pictures = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS

const MARKDOWN = `## This week

What we want to **finish** before *summer*, and ~~maybe~~ \`who\` is doing it, with a [link](https://elsewhere.example/plan).

- [x] Order the paint
- [ ] Measure the hall
  - both walls
- Keep the old shelves

1. Clear the room
2. Fill the cracks

> Measure twice, cut once.
>
> - and write it down

- Run this:

  \`\`\`typescript
  const area = width * height
  \`\`\`

| Room | Work |
| --- | --- |
| Kitchen | Paint the walls |
| Hall | Fit the shelves |

---

![a sketch](https://pictures.example/held.png)

<details>
<summary>More</summary>
</details>

مرحبا **بالعالم** 👩‍👩‍👧

\`\`\`canvas
card ask: ### Ask\\nThree customers first
card price: Keep the old price for a year
arrow page -> ask
arrow ask -> price: if they say yes
\`\`\``

let errors: string[]
let outside: string[]

test.beforeEach(async ({ page, baseURL }) => {
  errors = []
  outside = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  page.context().on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(baseURL!) && !url.startsWith('data:') && !url.startsWith('blob:')) outside.push(url)
  })
  await page.goto('/dev/notes-editor.html')
  await expect(page.locator('affine-paragraph').first()).toBeVisible()
})

test.afterEach(() => {
  expect(errors).toEqual([])
  expect(outside).toEqual([])
})

const words = (text: string): string[] => text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

async function stored(page: Page): Promise<Y.Doc> {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, new Uint8Array(await page.evaluate(() => (window as never as { notesEditor: Harness }).notesEditor.state())))
  return doc
}

const made = (markdown: string): Y.Doc => {
  const doc = new Y.Doc()
  // Not the sample's own heading, which would be left out as a repeat of the title.
  writeNote(doc, { title: 'A note', markdown }, files)
  return doc
}

async function open(page: Page, doc: Y.Doc): Promise<void> {
  await page.evaluate((update) => (window as never as { notesEditor: Harness }).notesEditor.open(update), [...Y.encodeStateAsUpdate(doc)])
}

async function picture(page: Page, name: string): Promise<void> {
  if (pictures) await page.screenshot({ path: path.join(pictures, `${name}.png`), fullPage: true })
}

test('a note made with the editor goes to Markdown and back unchanged', async ({ page }) => {
  const doc = await stored(page)
  const read = readNote(doc, files)
  for (const said of ['Spring plan', 'Order the paint', 'Measure twice, cut once.', 'const area = width * height', 'Fit the shelves', 'shopping-list.txt']) {
    expect(read.markdown).toContain(said)
  }
  // The canvas's shapes, frame and their words.
  expect(read.markdown).toContain('Shelves')
  expect(read.markdown).toContain('Jobs')
  const before = Y.encodeStateAsUpdate(doc)
  saveNote(doc, read, read.markdown, files)
  saveNote(doc, read, `${read.markdown}\n\n`, files)
  expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  // What was read makes a note that reads the same.
  const again = readNote(made(read.markdown.slice(0, read.markdown.indexOf('```canvas'))), files)
  expect(words(again.markdown)).toEqual(words(read.markdown.slice(0, read.markdown.indexOf('```canvas'))))
})

test('a note made from Markdown opens with every block shown', async ({ page }) => {
  const doc = made(MARKDOWN)
  await open(page, doc)
  await expect(page.locator('affine-table')).toBeVisible()
  await expect(page.locator('affine-list')).toHaveCount(8)
  await expect(page.locator('affine-divider')).toHaveCount(1)
  await expect(page.locator('affine-image')).toHaveCount(1)
  await expect(page.locator('affine-code')).toHaveCount(2)
  const shown = await page.locator('.human-note').innerText()
  for (const said of ['This week', 'finish', 'both walls', 'and write it down', 'const area', 'Paint the walls', 'بالعالم', 'More']) {
    expect(shown).toContain(said)
  }
  await picture(page, 'markdown-page')
  await page.evaluate(() => (window as never as { notesEditor: Harness }).notesEditor.mount('canvas'))
  // The page's card and the two the canvas block made.
  await expect(page.locator('affine-edgeless-note')).toHaveCount(3)
  await expect(page.locator('affine-edgeless-note').filter({ hasText: 'Three customers first' })).toBeVisible()
  await expect(page.locator('affine-edgeless-note').filter({ hasText: 'Keep the old price' })).toBeVisible()
  await page.keyboard.press('Alt+1')
  await page.waitForTimeout(800)
  await picture(page, 'markdown-canvas')
})

test('a save reaches a page that has the note open', async ({ page }) => {
  const doc = made('## Plan\n\nbuy paint\n\n- clear the room')
  await open(page, doc)
  await expect(page.getByText('buy paint')).toBeVisible()
  const read = readNote(doc, files)
  const before = Y.encodeStateVector(doc)
  // A new word, a paragraph turned into a task, a new block and a new card.
  saveNote(doc, read, '## Plan\n\n- [ ] buy white paint\n- clear the whole room\n\nthen rest\n\n```canvas\ncard a: and a card\n```', files)
  await page.evaluate((update) => (window as never as { notesEditor: Harness }).notesEditor.receive(update), [...Y.encodeStateAsUpdate(doc, before)])
  await expect(page.getByText('buy white paint')).toBeVisible()
  await expect(page.getByText('clear the whole room')).toBeVisible()
  await expect(page.getByText('then rest')).toBeVisible()
  await expect(page.locator('affine-list')).toHaveCount(2)
  await page.evaluate(() => (window as never as { notesEditor: Harness }).notesEditor.mount('canvas'))
  await expect(page.locator('affine-edgeless-note').filter({ hasText: 'and a card' })).toBeVisible()
})
