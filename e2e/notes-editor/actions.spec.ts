/**
 * One thing a person does reaches the live connection as one marked update, although the editor makes several writes of
 * it (specs/025-notes-canvas: plan.md P5). In a real browser, on the development page.
 */
import { expect, test, type Page } from '@playwright/test'

interface Harness {
  record(): void
  sent(): boolean[]
  text(): string
  kept(): string[]
  blocks(): string[]
}

const harness = <T>(page: Page, read: (editor: Harness) => T): Promise<T> =>
  page.evaluate(`(${read.toString()})(window.notesEditor)`) as Promise<T>

async function open(page: Page, lines: string[]): Promise<void> {
  await page.goto('/dev/notes-editor.html?empty=1')
  await expect(page.locator('editor-host')).toBeVisible()
  await page.locator('affine-paragraph rich-text').last().click()
  for (const [index, line] of lines.entries()) {
    if (index) await page.keyboard.press('Enter')
    await page.keyboard.type(line, { delay: 10 })
  }
}

/** What the next thing done sends: waits for the note to read as expected and then until nothing more is written. */
async function sends(page: Page, act: () => Promise<unknown>, text: string): Promise<boolean[]> {
  await page.waitForTimeout(300)
  await harness(page, (editor) => editor.record())
  await act()
  await expect.poll(async () => (await harness(page, (editor) => editor.text())).trimStart()).toBe(text)
  await page.waitForTimeout(500)
  return harness(page, (editor) => editor.sent())
}

/** Puts the caret in the line that reads `words`, `at` characters in. */
async function caret(page: Page, words: string, at: number): Promise<void> {
  await page.getByText(words, { exact: true }).click()
  await page.keyboard.press('Home')
  for (let step = 0; step < at; step++) await page.keyboard.press('ArrowRight')
}

async function select(page: Page, count: number): Promise<void> {
  for (let step = 0; step < count; step++) await page.keyboard.press('Shift+ArrowRight')
}

test('a typed letter is one action', async ({ page }) => {
  await open(page, ['Pears'])
  expect(await sends(page, () => page.keyboard.type('!'), 'Pears!')).toEqual([true])
})

for (const [name, lines, words] of [['a paragraph', ['Apples and pears'], 'Apples and pears'], ['a list item', ['- Apples and pears'], 'Apples and pears']] as const) {
  test(`Enter in ${name} is one action`, async ({ page }) => {
    await open(page, [...lines])
    await caret(page, words, 7)
    expect(await sends(page, () => page.keyboard.press('Enter'), 'Apples \nand pears')).toEqual([true])
  })
}

test('Enter over selected text is one action', async ({ page }) => {
  await open(page, ['Apples and pears'])
  await caret(page, 'Apples and pears', 6)
  await select(page, 5)
  expect(await sends(page, () => page.keyboard.press('Enter'), 'Apples\npears')).toEqual([true])
})

test('Backspace and Delete between blocks are one action each', async ({ page }) => {
  await open(page, ['Apples', 'Pears', 'Plums'])
  await caret(page, 'Pears', 0)
  expect(await sends(page, () => page.keyboard.press('Backspace'), 'ApplesPears\nPlums')).toEqual([true])
  await page.keyboard.press('End')
  expect(await sends(page, () => page.keyboard.press('Delete'), 'ApplesPearsPlums')).toEqual([true])
})

test('deleting a selection over two blocks is one action', async ({ page }) => {
  await open(page, ['Apples', 'Pears'])
  await caret(page, 'Apples', 3)
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(() => page.evaluate(() => getSelection()!.toString().length)).toBeGreaterThan(2)
  await harness(page, (editor) => editor.record())
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(500)
  expect(await harness(page, (editor) => editor.sent())).toEqual([true])
})

for (const [habit, made] of [['- ', 'affine:list:bulleted'], ['1. ', 'affine:list:numbered'], ['[] ', 'affine:list:todo'], ['``` ', 'affine:code']] as const) {
  test(`the "${habit.trim()}" habit is one action`, async ({ page }) => {
    await open(page, ['Apples'])
    await caret(page, 'Apples', 0)
    await page.keyboard.type(habit.slice(0, -1), { delay: 10 })
    await page.waitForTimeout(300)
    await harness(page, (editor) => editor.record())
    await page.keyboard.press('Space')
    await expect.poll(() => harness(page, (editor) => editor.blocks())).toContain(made)
    await page.waitForTimeout(500)
    expect(await harness(page, (editor) => editor.sent())).toEqual([true])
  })
}

for (const [name, clipboard, text] of [
  ['one line', 'extra-', 'Apples and extra-pears'],
  ['several paragraphs', 'one\n\ntwo', 'Apples and one\ntwopears'],
] as const) {
  test(`pasting ${name} at the caret is one action`, async ({ page }) => {
    await open(page, ['Apples and pears'])
    await caret(page, 'Apples and pears', 11)
    const paste = () => page.evaluate((words) => {
      const data = new DataTransfer()
      data.setData('text/plain', words)
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true }))
    }, clipboard)
    expect(await sends(page, paste, text)).toEqual([true])
  })
}

test('pasting several paragraphs over a selection is sent in marked updates only', async ({ page }) => {
  await open(page, ['Apples and pears'])
  await caret(page, 'Apples and pears', 7)
  await select(page, 4)
  const paste = () => page.evaluate(() => {
    const data = new DataTransfer()
    data.setData('text/plain', 'one\n\ntwo')
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true }))
  })
  expect(await sends(page, paste, 'Apples one\ntwopears')).not.toContain(false)
})

// The editor writes a cut once the clipboard has answered, well after the keys.
test('a cut in one block is one action', async ({ page }) => {
  await open(page, ['Apples and pears'])
  await caret(page, 'Apples and pears', 6)
  await select(page, 4)
  expect(await sends(page, () => page.keyboard.press('ControlOrMeta+x'), 'Apples pears')).toEqual([true])
})

test('a cut across two blocks is one action', async ({ page }) => {
  await open(page, ['Apples', 'Pears'])
  await caret(page, 'Apples', 3)
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(() => page.evaluate(() => getSelection()!.toString().length)).toBeGreaterThan(2)
  await page.waitForTimeout(300)
  await harness(page, (editor) => editor.record())
  await page.keyboard.press('ControlOrMeta+x')
  await expect.poll(async () => (await harness(page, (editor) => editor.sent())).length).toBeGreaterThan(0)
  await page.waitForTimeout(800)
  expect(await harness(page, (editor) => editor.sent())).toEqual([true])
})

test('dragging a block by its handle is one action', async ({ page }) => {
  await open(page, ['Apples', 'Pears'])
  const box = (await page.getByText('Pears', { exact: true }).boundingBox())!
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2, { steps: 5 })
  await page.mouse.move(box.x + box.width / 3 + 2, box.y + box.height / 2)
  const handle = page.locator('affine-drag-handle-widget .affine-drag-handle-container')
  await expect(handle).toBeVisible()
  const from = (await handle.boundingBox())!
  const to = (await page.getByText('Apples', { exact: true }).boundingBox())!
  const drag = async () => {
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2, { steps: 5 })
    await page.mouse.down()
    await page.mouse.move(from.x + 20, from.y - 10, { steps: 5 })
    await page.mouse.move(to.x + 30, to.y + 2, { steps: 20 })
    await expect(page.locator('affine-drop-indicator').first()).toBeAttached()
    await page.mouse.up()
  }
  await harness(page, (editor) => editor.record())
  await drag()
  // `text` reads the blocks as they were made, and `kept` as they stand in the note.
  await expect.poll(async () => (await harness(page, (editor) => editor.kept())).filter((line) => /Apples|Pears/.test(line)).map((line) => line.match(/Apples|Pears/)![0])).toEqual(['Pears', 'Apples'])
  await page.waitForTimeout(500)
  expect(await harness(page, (editor) => editor.sent())).toEqual([true])
})
