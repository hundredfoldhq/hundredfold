/**
 * What this app does right where the editor as published does not: each is a change of ours to it, or a part of
 * ours around it. In a real browser, on the development page, as `notes-editor.spec.ts`.
 */
import { expect, test, type Page } from '@playwright/test'

/** What the development page puts on `window.notesEditor`, as far as it is read here. */
interface Harness {
  doc: { getMap(name: string): Map<string, Map<string, unknown>> }
}

let errors: string[]

test.beforeEach(async ({ page }) => {
  errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
})

test.afterEach(() => expect(errors).toEqual([]))

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/dev/notes-editor.html${query}`)
  await expect(page.locator('editor-host')).toBeVisible()
  await page.locator('editor-host').evaluate((host) => (host as unknown as { updateComplete: Promise<unknown> }).updateComplete)
}

/** The blocks holding words, as `flavour:type words`, each indented by how deep it sits in the note. */
const outline = (page: Page) =>
  page.evaluate(() => {
    const blocks = (window as unknown as { notesEditor: Harness }).notesEditor.doc.getMap('blocks')
    const of = (id: string, depth: number): string[] => {
      const block = blocks.get(id)!
      const children = (block.get('sys:children') as { toArray(): string[] }).toArray()
      const text = block.get('prop:text')
      const mine = text === undefined ? [] : [`${'  '.repeat(depth)}${String(block.get('sys:flavour')).replace('affine:', '')}:${String(block.get('prop:type'))} ${String(text)}`]
      return [...mine, ...children.flatMap((child) => of(child, mine.length ? depth + 1 : depth))]
    }
    return [...blocks.keys()].filter((id) => blocks.get(id)!.get('sys:flavour') === 'affine:page').flatMap((id) => of(id, 0))
  })

for (const [typed, type] of [['# ', 'h1'], ['> ', 'quote']] as const) {
  for (const children of [false, true]) {
    test(`"${typed.trim()} " at the start of a list item ${children ? 'with items under it ' : ''}keeps its words`, async ({ page }) => {
      await open(page, '?empty=1')
      await page.locator('affine-paragraph rich-text').last().click()
      await page.keyboard.type('- Water the plants', { delay: 10 })
      if (children) {
        await page.keyboard.press('Enter')
        await page.keyboard.press('Tab')
        await page.keyboard.type('the fern first', { delay: 10 })
      }
      const under = children ? ['  list:bulleted the fern first'] : []
      await expect.poll(() => outline(page)).toEqual(['list:bulleted Water the plants', ...under])

      await page.getByText('Water the plants').click()
      await page.keyboard.press('Home')
      await page.keyboard.type(typed, { delay: 10 })
      await expect.poll(() => outline(page)).toEqual([`paragraph:${type} Water the plants`, ...under])
      await expect(page.locator('affine-paragraph rich-text', { hasText: 'Water the plants' })).toBeVisible()
      if (children) await expect(page.getByText('the fern first')).toBeVisible()
    })
  }
}

test('a page copied as plain text has the words of its tables, a row to a line', async ({ page, browserName }) => {
  // What the editor writes is kept here, as not every browser lets a test read the clipboard back.
  await page.addInitScript(() => {
    navigator.clipboard.write = async ([item]) => {
      Object.assign(window, { copied: await (await item.getType('text/plain')).text() })
    }
  })
  await open(page, '')
  await expect(page.locator('affine-table')).toContainText('Kitchen')
  await page.locator('rich-text', { hasText: 'who is doing' }).click()
  const selected = () =>
    page.locator('editor-host').evaluate((host) => (host as unknown as { std: { selection: { value: { type: string }[] } } }).std.selection.value.map((one) => one.type))
  await expect.poll(selected).toContain('text')
  // The line's words, then the line, then the page.
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('ControlOrMeta+a')
    await page.waitForTimeout(300)
  }
  await expect.poll(async () => (await selected()).filter((type) => type === 'block').length).toBeGreaterThan(5)
  // Emulated WebKit raises no copy for a key while only blocks are selected, so there the event is made here.
  if (browserName === 'webkit') await page.evaluate(() => void document.activeElement!.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true })))
  else await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(() => page.evaluate(() => (window as { copied?: string }).copied)).toContain('Room\tWork\tDone by\nKitchen\tPaint the walls\tMay\nHall\tFit the shelves\tJune')
})

test('a table copied as plain text has its rows and columns in the order it shows them', async ({ page, browserName }) => {
  await page.addInitScript(() => {
    navigator.clipboard.write = async ([item]) => {
      Object.assign(window, { copied: await (await item.getType('text/plain')).text() })
    }
  })
  await open(page, '')
  await expect(page.locator('affine-table')).toContainText('Kitchen')
  // The last row to the top and the last column to the left, which the table does by keys that sort before the others.
  await page.locator('affine-table').evaluate((table) => {
    const { dataManager } = table as unknown as { dataManager: { moveRow(from: number, after?: number): void; moveColumn(from: number, after?: number): void } }
    dataManager.moveRow(2, undefined)
    dataManager.moveColumn(2, undefined)
  })
  await page.locator('rich-text', { hasText: 'who is doing' }).click()
  const selected = () =>
    page.locator('editor-host').evaluate((host) => (host as unknown as { std: { selection: { value: { type: string }[] } } }).std.selection.value.map((one) => one.type))
  await expect.poll(selected).toContain('text')
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('ControlOrMeta+a')
    await page.waitForTimeout(300)
  }
  await expect.poll(async () => (await selected()).filter((type) => type === 'block').length).toBeGreaterThan(5)
  if (browserName === 'webkit') await page.evaluate(() => void document.activeElement!.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true })))
  else await page.keyboard.press('ControlOrMeta+c')
  await expect.poll(() => page.evaluate(() => (window as { copied?: string }).copied)).toContain('June\tHall\tFit the shelves\nDone by\tRoom\tWork\nMay\tKitchen\tPaint the walls')
})

const texts = (page: Page) => page.evaluate(() => (window as unknown as { notesEditor: { texts(): { insert: string }[][] } }).notesEditor.texts().map((deltas) => deltas.map((one) => one.insert).join('')))

test('the undo keys take back one step at a time, and do it again', async ({ page }) => {
  await open(page, '?empty=1')
  await page.locator('affine-paragraph rich-text').last().click()
  for (const word of ['one ', 'two ', 'three']) {
    await page.keyboard.type(word, { delay: 10 })
    await page.waitForTimeout(900)
  }
  for (const left of ['one two ', 'one ', '']) {
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => outline(page)).toEqual([`paragraph:text ${left}`])
  }
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect.poll(() => outline(page)).toEqual(['paragraph:text one '])
})

for (const [where, block, words] of [
  ['a table cell', 'affine-table rich-text', 'Kitchen'],
  ['a code block', 'affine-code rich-text', 'const area'],
] as const) {
  test(`the undo keys take back what was typed in ${where}, and that only`, async ({ page }) => {
    await open(page, '')
    await page.locator('rich-text', { hasText: 'who is doing' }).click()
    await page.keyboard.press('End')
    await page.keyboard.type(' Soon.', { delay: 10 })
    await page.waitForTimeout(900)
    // Clicked until the caret is there: the first click out of a paragraph into a table cell does not leave one.
    await expect
      .poll(async () => {
        await page.locator(block, { hasText: words }).first().click()
        await page.waitForTimeout(500)
        return page.evaluate(() => document.activeElement !== document.body)
      })
      .toBe(true)
    await page.keyboard.press('End')
    await page.keyboard.type('zz', { delay: 10 })
    await expect.poll(async () => (await texts(page)).join()).toContain('zz')
    await page.waitForTimeout(900)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(async () => (await texts(page)).join()).not.toContain('zz')
    await page.waitForTimeout(300)
    expect((await texts(page)).join()).toContain('doing it. Soon.')
  })
}

test('after an undo, and a redo, typing goes where the change was', async ({ page }) => {
  await open(page, '?empty=1')
  await page.locator('affine-paragraph rich-text').last().click()
  await page.keyboard.type('Water the plants', { delay: 10 })
  for (let i = 0; i < ' the plants'.length; i++) await page.keyboard.press('ArrowLeft')
  await page.waitForTimeout(900)
  await page.keyboard.type('zzz', { delay: 10 })
  await page.waitForTimeout(900)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => outline(page)).toEqual(['paragraph:text Water the plants'])
  await page.waitForTimeout(300)
  await page.keyboard.type('qq', { delay: 10 })
  await expect.poll(() => outline(page)).toEqual(['paragraph:text Waterqq the plants'])
  // And an undone change done again takes the caret to the end of what came back.
  await page.waitForTimeout(900)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => outline(page)).toEqual(['paragraph:text Water the plants'])
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect.poll(() => outline(page)).toEqual(['paragraph:text Waterqq the plants'])
  await page.waitForTimeout(300)
  await page.keyboard.type('!', { delay: 10 })
  await expect.poll(() => outline(page)).toEqual(['paragraph:text Waterqq! the plants'])
})

const copy = <T>(page: Page, call: 'state' | 'receive' | 'open', update?: number[]) =>
  page.evaluate(([call, update]) => (window as unknown as { notesEditor: Record<string, (update?: number[]) => unknown> }).notesEditor[call as string]!(update as number[]), [call, update] as const) as Promise<T>

test('with two copies of a note open, the undo keys take back only what was typed in that copy', async ({ page, context }) => {
  await open(page, '?empty=1')
  const other = await context.newPage()
  await open(other, '?empty=1')
  await copy(other, 'open', await copy<number[]>(page, 'state'))
  const exchange = async () => {
    await copy(other, 'receive', await copy<number[]>(page, 'state'))
    await copy(page, 'receive', await copy<number[]>(other, 'state'))
  }
  const type = async (where: Page, words: string) => {
    await where.bringToFront()
    await where.locator('affine-paragraph rich-text').last().click()
    await where.keyboard.press('End')
    await where.keyboard.type(words, { delay: 10 })
    await where.waitForTimeout(900)
    await exchange()
    await expect.poll(() => outline(where)).toEqual(await outline(where === page ? other : page))
  }
  await type(page, 'mine ')
  await type(other, 'theirs ')
  await type(page, 'again ')
  await type(other, 'last')
  await expect.poll(() => outline(page)).toEqual(['paragraph:text mine theirs again last'])

  await page.bringToFront()
  for (const left of ['mine theirs last', 'theirs last', 'theirs last']) {
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => outline(page)).toEqual([`paragraph:text ${left}`])
  }
  await exchange()
  await expect.poll(() => outline(other)).toEqual(['paragraph:text theirs last'])
  await page.keyboard.press('ControlOrMeta+Shift+Z')
  await expect.poll(() => outline(page)).toEqual(['paragraph:text mine theirs last'])
})

test.describe('on a Mac', () => {
  test.beforeEach(async ({ page }) => {
    // The editor picks its keys by what the browser says it runs on.
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
  })

  test('Cmd with Z takes back, and with Shift does it again', async ({ page }) => {
    await open(page, '?empty=1')
    await page.locator('affine-paragraph rich-text').last().click()
    await page.keyboard.type('one', { delay: 10 })
    await page.waitForTimeout(900)
    await page.keyboard.press('Meta+z')
    await expect.poll(() => outline(page)).toEqual(['paragraph:text '])
    await page.keyboard.press('Meta+Shift+Z')
    await expect.poll(() => outline(page)).toEqual(['paragraph:text one'])
  })
})

const button = (page: Page, name: 'Undo' | 'Redo') => page.getByRole('button', { name, exact: true })

test.describe('on a phone', () => {
  test.use({ hasTouch: true })

  test.beforeEach(async ({ page }) => {
    // Not every engine calls a finger the pointer for being given touch, so the page is told.
    await page.addInitScript(() => {
      const ask = window.matchMedia.bind(window)
      window.matchMedia = (query) => (query === '(pointer: coarse)' ? ask('all') : ask(query))
    })
  })

  test('Undo and Redo are buttons, off when there is nothing for them to do', async ({ page }) => {
    await open(page, '?empty=1&try=1')
    await expect(button(page, 'Undo')).toBeDisabled()
    await expect(button(page, 'Redo')).toBeDisabled()

    await page.locator('affine-paragraph rich-text').last().click()
    await page.keyboard.type('Water the plants', { delay: 10 })
    await expect(button(page, 'Undo')).toBeEnabled()
    await expect(button(page, 'Redo')).toBeDisabled()

    await button(page, 'Undo').click()
    await expect.poll(() => outline(page)).toEqual(['paragraph:text '])
    await expect(button(page, 'Undo')).toBeDisabled()
    await expect(button(page, 'Redo')).toBeEnabled()

    await button(page, 'Redo').click()
    await expect.poll(() => outline(page)).toEqual(['paragraph:text Water the plants'])
    // The caret never left the note.
    await page.keyboard.type(' today', { delay: 10 })
    await expect.poll(() => outline(page)).toEqual(['paragraph:text Water the plants today'])
  })

  test('Undo takes back a word still being composed, and the line takes typing afterwards', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Composition is driven through the Chrome debugging protocol')
    await open(page, '?empty=1&try=1')
    await page.locator('affine-paragraph rich-text').last().click()
    await page.keyboard.type('first words ', { delay: 10 })
    // Long enough that the next word is a step of its own to undo.
    await page.waitForTimeout(800)
    const session = await page.context().newCDPSession(page)
    await session.send('Input.imeSetComposition', { text: 'abc', selectionStart: 3, selectionEnd: 3 })
    await button(page, 'Undo').click()
    await expect.poll(() => outline(page)).toEqual(['paragraph:text first words '])
    await page.keyboard.type('qq', { delay: 10 })
    await expect.poll(() => outline(page)).toEqual(['paragraph:text first words qq'])
  })

  test('Undo is on while the first word of an empty note is still being composed', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Composition is driven through the Chrome debugging protocol')
    await open(page, '?empty=1&try=1')
    await page.locator('affine-paragraph rich-text').last().click()
    const session = await page.context().newCDPSession(page)
    await session.send('Input.imeSetComposition', { text: 'abc', selectionStart: 3, selectionEnd: 3 })
    await button(page, 'Undo').click()
    await expect.poll(() => outline(page)).toEqual(['paragraph:text '])
    await expect(button(page, 'Redo')).toBeEnabled()
  })

  test('a read-only note has both off', async ({ page }) => {
    await open(page, '?try=1&readonly=1')
    await expect(button(page, 'Undo')).toBeDisabled()
    await expect(button(page, 'Redo')).toBeDisabled()
  })
})

test('with a keyboard there are no Undo and Redo buttons', async ({ page }) => {
  await open(page, '?try=1')
  await expect(page.locator('#try')).toBeVisible()
  await expect(button(page, 'Undo')).toHaveCount(0)
  await expect(button(page, 'Redo')).toHaveCount(0)
})

// An undo or a redo that makes or removes a block leaves the caret where the change was, so typing goes on.
for (const [what, before, act] of [
  ['a split', 'list:bulleted Water the plants', async (page: Page) => page.keyboard.press('Enter')],
  ['a join', 'list:bulleted Water the plants', async (page: Page) => {
    await page.keyboard.press('Enter')
    await page.keyboard.type('x')
    await page.keyboard.press('Home')
    await page.waitForTimeout(700)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
  }],
] as const) {
  test(`after undoing and redoing ${what}, what is typed goes into the note`, async ({ page }) => {
    await open(page, '?empty=1')
    await page.locator('affine-paragraph rich-text').last().click()
    await page.keyboard.type('- Water the plants', { delay: 10 })
    await expect.poll(() => outline(page)).toEqual([before])
    // Past the time within which the history takes two changes for one.
    await page.waitForTimeout(700)
    await act(page)
    await page.waitForTimeout(700)
    const changed = await outline(page)

    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(200)
    const undone = await outline(page)
    await page.keyboard.type('A', { delay: 10 })
    await expect.poll(async () => (await outline(page)).join('|')).toContain('A')
    await page.waitForTimeout(700)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => outline(page)).toEqual(undone)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await page.waitForTimeout(200)
    await page.keyboard.type('B', { delay: 10 })
    await expect.poll(async () => (await outline(page)).join('|')).toContain('B')
    expect(changed).not.toEqual([])
  })
}
