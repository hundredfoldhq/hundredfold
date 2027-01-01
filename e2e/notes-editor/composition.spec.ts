/**
 * Composing keyboards. The steps replayed here are the order of events, and the places, that the AOSP keyboard gave
 * in an Android web view: it composes over words already there, and a composition may end with nothing composed.
 * The last tests use Chromium's own composition calls, as a desktop input method does.
 */
import { expect, test, type Page } from '@playwright/test'

type Delta = { insert: string; attributes?: Record<string, unknown> }

declare global {
  interface Window {
    composer: { at(line: string, from: number, to?: number): void; start(): void; update(data: string, target: [number, number]): void; end(data: string): void }
  }
}

const LINE = 'What we want to finish before the summer, and who is doing it.'

/** What the keyboard does to the page, offsets counted from the start of the line. */
function composer() {
  let line = ''
  const root = () => [...document.querySelectorAll('rich-text')].find((one) => one.textContent!.replaceAll('\u200b', '').includes(line))!
  const point = (offset: number): [Text, number] => {
    const walker = document.createTreeWalker(root().querySelector('v-line')!.parentElement!, NodeFilter.SHOW_TEXT, (node) =>
      node.parentElement!.closest('[data-v-text]') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
    let left = offset
    let last: Text | null = null
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const length = node.data.replaceAll('\u200b', '').length
      if (left <= length) return [node, left + (node.data.startsWith('\u200b') ? 1 : 0)]
      left -= length
      last = node
    }
    return [last!, last!.length]
  }
  const range = (from: number, to: number) => {
    const made = document.createRange()
    made.setStart(...point(from))
    made.setEnd(...point(to))
    return made
  }
  const target = () => document.getSelection()!.anchorNode!.parentElement!
  window.composer = {
    at(find, from, to = from) {
      line = find
      const made = range(from, to)
      getSelection()!.setBaseAndExtent(made.startContainer, made.startOffset, made.endContainer, made.endOffset)
    },
    start: () => target().dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true, composed: true })),
    update(data, [from, to]) {
      const replaced = range(from, to)
      const event = new InputEvent('beforeinput', { inputType: 'insertCompositionText', data, isComposing: true, bubbles: true, composed: true })
      const { startContainer, startOffset, endContainer, endOffset } = replaced
      Object.defineProperty(event, 'getTargetRanges', { value: () => [new StaticRange({ startContainer, startOffset, endContainer, endOffset })] })
      target().dispatchEvent(event)
      // Which the browser does itself: a composition is not the page's to stop.
      // Over letters drawn apart, bold and plain, it is left as it is: the line is drawn again from the note.
      if (startContainer !== endContainer) return
      // In the same piece of text, as the browser does: the editor reads each span as holding one.
      const written = startContainer as Text
      written.replaceData(startOffset, endOffset - startOffset, data)
      getSelection()!.collapse(written, startOffset + data.length)
    },
    end: (data) => target().dispatchEvent(new CompositionEvent('compositionend', { data, bubbles: true, composed: true })),
  }
}

async function open(page: Page, query = ''): Promise<void> {
  await page.addInitScript(composer)
  await page.goto(`/dev/notes-editor.html${query}`)
  await page.locator('editor-host').evaluate((host) => (host as unknown as { updateComplete: Promise<unknown> }).updateComplete)
}

/** Each step is followed by a wait, as there is between a person's keys: the editor hears of the caret late. */
async function play(page: Page, ...steps: string[]): Promise<void> {
  for (const step of steps) {
    await page.evaluate(step)
    await page.waitForTimeout(60)
  }
}

const harness = 'window.notesEditor'
const texts = (page: Page) => page.evaluate(`${harness}.texts()`) as Promise<Delta[][]>
const line = async (page: Page, find: string) => (await texts(page)).find((deltas) => deltas.map((d) => d.insert).join('').includes(find))!
const words = async (page: Page, find: string) => (await line(page, find)).map((d) => d.insert).join('')

async function inTheWord(page: Page): Promise<void> {
  await open(page)
  await page.locator('rich-text', { hasText: 'who is doing' }).click()
  await play(page, `composer.at('who is doing', 61)`, 'composer.start()')
}

const ADD_A_LETTER = [`composer.update('its', [59, 61])`, `composer.update('its', [59, 62])`]

test('a letter added to a word the keyboard took up is added once', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_A_LETTER, `composer.end('its')`)
  await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('it.', 'its.'))
})

test('a composition that begins as the last one ends does not move it', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_A_LETTER)
  // The keyboard takes up its next word in the same breath, before the line has been drawn again.
  await play(page, `composer.end('its'); composer.start()`)
  await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('it.', 'its.'))
})

test('a suggestion takes the place of the word', async ({ page }) => {
  await inTheWord(page)
  await play(page, `composer.update('if', [59, 61])`, `composer.end('if')`)
  await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('it.', 'if.'))
})

test('a word deleted letter by letter is gone', async ({ page }) => {
  await inTheWord(page)
  await play(page, `composer.update('i', [59, 61])`, `composer.update('', [59, 60])`, `composer.end('')`)
  await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('it.', '.'))
})

test('a caret that only passes through a word changes nothing', async ({ page }) => {
  await inTheWord(page)
  await play(page, `composer.at('who is doing', 19)`, `composer.end('it')`, 'composer.start()')
  expect(await words(page, 'who is')).toBe(LINE)
})

test('a word selected while the keyboard holds another stays selected', async ({ page }) => {
  await inTheWord(page)
  await play(page, `composer.at('who is doing', 5, 7)`, `composer.end('it')`)
  expect(await words(page, 'who is')).toBe(LINE)
  const selected = () => page.evaluate(() => {
    const { std } = document.querySelector('editor-host') as unknown as { std: { selection: { value: { from?: { index: number; length: number } }[] } } }
    return std.selection.value[0]?.from
  })
  await expect.poll(selected).toMatchObject({ index: 5, length: 2 })
})

test('words are kept when the caret has left the line before the keyboard finishes them', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_A_LETTER, `composer.at('Measure the hall', 0)`, `composer.end('its')`)
  await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('it.', 'its.'))
  expect(await words(page, 'Measure the hall')).toBe('Measure the hall')
})

for (const [where, index, typed, result] of [
  ['before the word in the same line', 0, 'So: ', `So: ${LINE.replace('it.', 'its.')}`],
  ['right before the word', 59, 'all of ', LINE.replace('it.', 'all of its.')],
  ['inside the word', 60, 'X', LINE.replace('it.', 'iXts.')],
  ['right after the word', 61, '!', LINE.replace('it.', 'its!.')],
] as const) {
  test(`somebody else typing ${where} during a composition loses and doubles nothing`, async ({ page }) => {
    await inTheWord(page)
    await play(page, ...ADD_A_LETTER, `${harness}.typeElsewhere('who is doing', ${index}, '${typed}')`, `composer.end('its')`)
    await expect.poll(() => words(page, 'who is')).toBe(result)
  })
}

const caret = (page: Page) =>
  page.evaluate(() => {
    const { std } = document.querySelector('editor-host') as unknown as { std: { selection: { value: { from?: { index: number } }[] } } }
    return std.selection.value[0]?.from?.index
  })

for (const [where, index] of [
  ['inside the composed word', 60],
  ['elsewhere in the line', 5],
] as const) {
  test(`a caret the keyboard left ${where} stays there`, async ({ page }) => {
    await inTheWord(page)
    await play(page, ...ADD_A_LETTER, `composer.at('who is doing', ${index})`, `composer.end('its')`)
    await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('it.', 'its.'))
    // Long enough for a caret moved after the line was drawn again to be heard of.
    await page.waitForTimeout(300)
    expect(await caret(page)).toBe(index)
  })
}

// "doing" runs from 53 to 58.
for (const [where, offset] of [
  ['the start', 0],
  ['the middle', 2],
  ['the end', 5],
] as const) {
  test(`a letter added at ${where} of a word, twice in a row, leaves the caret after it`, async ({ page }) => {
    await open(page)
    await page.locator('rich-text', { hasText: 'who is doing' }).click()
    let word = 'doing'
    for (const [nth, letter] of ['X', 'Y'].entries()) {
      const at = offset === 5 ? word.length : offset + nth
      const next = word.slice(0, at) + letter + word.slice(at)
      // The keyboard takes up the word round the caret, writes it anew, and leaves the caret after the new letter.
      await play(
        page,
        `composer.at('who is', ${53 + at})`,
        'composer.start()',
        `composer.update('${next}', [53, ${53 + word.length}])`,
        `composer.at('who is', ${53 + at + 1})`,
        `composer.end('${next}')`,
      )
      word = next
      await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('doing', word))
      await page.waitForTimeout(300)
      expect(await caret(page)).toBe(53 + at + 1)
    }
  })
}

test('somebody else replacing a letter of the word during a composition keeps theirs', async ({ page }) => {
  await inTheWord(page)
  await play(page, `composer.update('dzzng', [53, 58])`, `${harness}.typeElsewhere('who is doing', 54, 'Z', 1)`, `composer.end('dzzng')`)
  await expect.poll(() => words(page, 'who is')).toContain('Z')
  expect(await words(page, 'who is')).toContain('zz')
})

// Fewer letters than they took away, so that the word ends up shorter than the keyboard knew it. "doing" runs from 53.
for (const [what, index, theirs, over] of [
  ['two letters with one new one', 54, 'Z', 2],
  ['three letters with one of those same letters', 54, 'n', 3],
  ['the whole word with a shorter one', 53, 'Go', 5],
] as const) {
  test(`somebody else replacing ${what} during a composition keeps theirs`, async ({ page }) => {
    await inTheWord(page)
    await play(page, `composer.update('dzzzg', [53, 58])`, `${harness}.typeElsewhere('who is doing', ${index}, '${theirs}', ${over})`, `composer.end('dzzzg')`)
    await expect.poll(() => words(page, 'who is')).toContain('zzz')
    const after = await words(page, 'who is')
    // Theirs as they wrote it, outside what was composed.
    expect(after.replace('zzz', '|')).toContain(theirs)
    expect(after).toContain('and who is ')
    expect(after).toContain(' it.')
  })
}

test('letters somebody else only took away during a composition do not come back beside it', async ({ page }) => {
  await inTheWord(page)
  await play(page, `composer.update('dzzzg', [53, 58])`, `${harness}.typeElsewhere('who is doing', 54, '', 2)`, `composer.end('dzzzg')`)
  await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('doing', 'dzzzg'))
})

// The keyboard takes up a word some time before it first changes it, with offsets from the line as it still shows.
test('somebody else typing earlier in the line before the first composed letter does not move the word', async ({ page }) => {
  await inTheWord(page)
  await play(page, `${harness}.typeElsewhere('who is doing', 0, 'So: ')`, ...ADD_A_LETTER, `composer.end('its')`)
  await expect.poll(() => words(page, 'who is')).toBe(`So: ${LINE.replace('it.', 'its.')}`)
  await expect(page.locator('rich-text', { hasText: 'who is' })).toContainText('So: What')
})

test('what somebody else typed is shown when a composition ends that changed nothing, and the caret stays by its letters', async ({ page }) => {
  await inTheWord(page)
  await play(page, `${harness}.typeElsewhere('who is doing', 0, 'So: ')`, `composer.end('')`)
  await expect(page.locator('rich-text', { hasText: 'who is' })).toContainText('So: What')
  expect(await words(page, 'who is')).toBe(`So: ${LINE}`)
  await expect.poll(() => caret(page)).toBe(61 + 'So: '.length)
})

const shown = (page: Page, find: string) => page.locator('rich-text', { hasText: find })
const unplaced = (page: Page) => page.evaluate(`${harness}.unplaced`) as Promise<string[]>
/** A keyboard that holds a word "doing" (53 to 58) and has made it "doings". */
const ADD_AN_S = [`composer.update('doings', [53, 58])`]

for (const [what, index, over, result] of [
  ['before the word', 0, 5, LINE.replace('What ', '').replace('doing', 'doings')],
  ['after the word', 58, 4, LINE.replace('doing it.', 'doings')],
  ['inside the word', 54, 2, LINE.replace('doing', 'dngs')],
] as const) {
  test(`letters somebody else takes away ${what} during a composition do not move it`, async ({ page }) => {
    await inTheWord(page)
    await play(page, ...ADD_AN_S, `${harness}.typeElsewhere('who is doing', ${index}, '', ${over})`, `composer.end('doings')`)
    await expect.poll(() => words(page, 'who is')).toBe(result)
  })
}

for (const what of ['remove', 'turn'] as const) {
  test(`a word being composed in a line somebody else ${what}s is handed back`, async ({ page }) => {
    await inTheWord(page)
    await play(page, ...ADD_AN_S, `${harness}.blockElsewhere('who is doing', '${what}')`)
    await expect.poll(() => unplaced(page)).toEqual(['doings'])
    // Nothing of it was written anywhere, and the note takes typing as before.
    expect((await texts(page)).flat().map((one) => one.insert).join('')).not.toContain('doings')
    await shown(page, 'Order the paint').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' today', { delay: 10 })
    await expect.poll(() => words(page, 'Order the paint')).toBe('Order the paint today')
  })
}

for (const how of ['indent', 'reorder'] as const) {
  test(`a word being composed in a line somebody else moves (${how}) is kept`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
    await inTheWord(page)
    // A line taken off the screen gets no end from the browser, and not every engine leaves a caret to send one to.
    await play(page, ...ADD_AN_S, `${harness}.blockElsewhere('who is doing', '${how}')`, `getSelection().anchorNode && composer.end('doings')`)
    await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('doing', 'doings'))
    await expect(shown(page, 'who is')).toContainText('doings')
    expect(await unplaced(page)).toEqual([])
    await shown(page, 'Order the paint').click()
    await page.keyboard.press('End')
    await page.keyboard.type(' today', { delay: 10 })
    await expect.poll(() => words(page, 'Order the paint')).toBe('Order the paint today')
    expect(errors).toEqual([])
  })
}

test('a word still being composed is in the note as soon as the editor is taken away', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S)
  const after = (await page.evaluate(`(${harness}.unmount(), ${harness}.texts())`)) as Delta[][]
  expect(after.flat().map((one) => one.insert).join('')).toContain(LINE.replace('doing', 'doings'))
})

// A screen may take the editor's element off the page first, and only then say it is done with it.
const REMOVE_AND_UNMOUNT = `document.querySelector('editor-host').remove(), ${harness}.unmount()`

test('a word still being composed is in the note when the editor is taken off the page and then closed', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S)
  const after = (await page.evaluate(`(${REMOVE_AND_UNMOUNT}, ${harness}.texts())`)) as Delta[][]
  expect(after.flat().map((one) => one.insert).join('')).toContain(LINE.replace('doing', 'doings'))
})

test('a word with no place left is handed back when the editor is taken off the page and then closed', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S)
  const given = await page.evaluate(`(${harness}.blockElsewhere('who is doing', 'remove'), ${REMOVE_AND_UNMOUNT}, ${harness}.unplaced)`)
  expect(given).toEqual(['doings'])
})

test('a word being composed in a line somebody else splits is kept', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S, `${harness}.blockElsewhere('who is doing', 'split', 44)`, `composer.end('doings')`)
  await expect.poll(async () => (await texts(page)).flat().map((one) => one.insert).join('')).toContain('doings')
  expect(await unplaced(page)).toEqual([])
})

test('what somebody else does to another line during a composition is shown at once, and hands nothing back', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S, `${harness}.typeElsewhere('Order the paint', 0, 'So: ')`)
  await expect(shown(page, 'Order the paint')).toContainText('So: Order')
  await play(page, `${harness}.blockElsewhere('Order the paint', 'remove')`, `composer.end('doings')`)
  await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('doing', 'doings'))
  expect(await unplaced(page)).toEqual([])
})

// Ways for the end of a composition never to come.
for (const [how, stop] of [
  ['focus leaves the note', `document.activeElement.blur()`],
  ['the tab is hidden', `Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange'))`],
  ['the note is closed', `window.notesEditor.mount('page', true)`],
] as const) {
  test(`when ${how} and no end comes, the word is kept and what others wrote is shown`, async ({ page }) => {
    await inTheWord(page)
    await play(page, ...ADD_AN_S, `${harness}.typeElsewhere('who is doing', 0, 'So: ')`, stop)
    const result = `So: ${LINE.replace('doing', 'doings')}`
    await expect.poll(() => words(page, 'who is')).toBe(result)
    await expect(shown(page, 'who is')).toContainText('So: What')
    await expect(shown(page, 'who is')).toContainText('doings')
  })
}

test('when the caret goes to another line and no end comes, the word goes in where it was written at the next key', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S, `composer.at('Measure the hall', 0)`)
  await page.keyboard.type('So: ', { delay: 30 })
  await expect.poll(() => words(page, 'who is')).toBe(LINE.replace('doing', 'doings'))
  await expect.poll(() => words(page, 'Measure the hall')).toBe('So: Measure the hall')
})

test('when a key follows and no end has come, the word is kept and the line takes typing', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S, `${harness}.typeElsewhere('who is doing', 0, 'So: ')`)
  await page.keyboard.type(' too', { delay: 30 })
  await expect.poll(() => words(page, 'who is')).toBe(`So: ${LINE.replace('doing', 'doings too')}`)
  await expect(shown(page, 'who is')).toContainText('doings too')
})

test('a word being composed when the note is locked is handed back', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S, `document.querySelector('editor-host').std.store.readonly = true`, `composer.end('doings')`)
  await expect.poll(() => unplaced(page)).toEqual(['doings'])
  expect(await words(page, 'who is')).toBe(LINE)
})

test('a cancelled composition leaves the note as others made it, and shows it', async ({ page }) => {
  await inTheWord(page)
  await play(page, `composer.at('who is doing', 61)`, `composer.update('nih', [61, 61])`, `${harness}.typeElsewhere('who is doing', 0, 'So: ')`, `composer.update('', [61, 64])`, `composer.end('')`)
  await expect.poll(() => words(page, 'who is')).toBe(`So: ${LINE}`)
  await expect(shown(page, 'who is')).toHaveText(`So: ${LINE}`)
})

test('what others write while a word is left open for long is shown at the next space', async ({ page }) => {
  await inTheWord(page)
  await play(page, ...ADD_AN_S)
  for (const [index, typed] of [[0, 'One '], [0, 'Two ']] as const) {
    await play(page, `${harness}.typeElsewhere('who is doing', ${index}, '${typed}')`)
    await page.waitForTimeout(1500)
  }
  await play(page, `composer.update('doings ', [53, 59])`, `composer.end('doings ')`)
  await expect(shown(page, 'who is')).toContainText('Two One What')
  await expect.poll(() => words(page, 'who is')).toBe(`Two One ${LINE.replace('doing', 'doings ')}`)
})

test('a word partly bold keeps its bold when a letter is added', async ({ page }) => {
  await open(page)
  await page.evaluate(`${harness}.format('doi', { bold: true })`)
  await page.locator('rich-text', { hasText: 'who is doing' }).click()
  await play(page, `composer.at('who is doing', 58)`, 'composer.start()', `composer.update('doings', [53, 58])`, `composer.end('doings')`)
  await expect.poll(async () => (await line(page, 'who is')).find((d) => d.attributes?.bold)?.insert).toBe('doi')
  expect(await words(page, 'who is')).toBe(LINE.replace('doing', 'doings'))
})

test.describe('a desktop input method', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Composition is driven through the Chrome debugging protocol')

  async function ime(page: Page) {
    const session = await page.context().newCDPSession(page)
    return {
      compose: async (value: string) => {
        await session.send('Input.imeSetComposition', { text: value, selectionStart: value.length, selectionEnd: value.length })
        await page.waitForTimeout(60)
      },
      commit: async (value: string) => {
        await session.send('Input.insertText', { text: value })
        await page.waitForTimeout(200)
      },
    }
  }

  const select = async (page: Page, find: string, from: number, length: number) => {
    // On its first line: a code block holds two.
    await page.locator('rich-text', { hasText: find }).first().click({ position: { x: 40, y: 8 } })
    // A table cell takes the caret a moment after the click, and keys pressed before then are lost.
    await page.waitForTimeout(400)
    await page.keyboard.press('Home')
    for (let i = 0; i < from; i++) await page.keyboard.press('ArrowRight')
    for (let i = 0; i < length; i++) await page.keyboard.press('Shift+ArrowRight')
    await page.waitForTimeout(200)
  }

  for (const [where, find, from, length] of [
    ['inside a word', 'who is doing', 2, 0],
    ['over selected words', 'Measure the hall', 8, 3],
    ['in a list item', 'Keep the old', 4, 0],
    ['in a heading', 'This week', 2, 0],
    ['in a table cell', 'Kitchen', 3, 0],
    ['in a code block', 'const area', 6, 0],
  ] as const) {
    test(`writes once ${where}, and a cancelled composition leaves the text`, async ({ page }) => {
      await open(page)
      const input = await ime(page)
      await select(page, find, from, length)
      const before = await words(page, find)
      await input.compose('nih')
      await input.compose('')
      await page.waitForTimeout(200)
      expect(await words(page, find)).toBe(before)

      await select(page, find, from, length)
      await input.compose('n')
      await input.compose('に')
      await input.commit('日本')
      const all = async () => (await texts(page)).map((d) => d.map((one) => one.insert).join(''))
      await expect.poll(all).toContain(before.slice(0, from) + '日本' + before.slice(from + length))
    })
  }

  // Characters that take two of a string's units each.
  for (const [start, over, composed] of [
    ['𠮷田さん ', 2, '𠮷野'],
    ['😀ab ', 3, '😀ac'],
  ] as const) {
    test(`composes ${composed} over part of ${start.trim()}`, async ({ page }) => {
      await open(page)
      await page.evaluate(`${harness}.typeElsewhere('Measure the hall', 0, '${start}')`)
      await select(page, 'Measure the hall', 0, over)
      const { compose, commit } = await ime(page)
      await compose(composed)
      await commit(composed)
      const before = [...start].slice(over).join('')
      await expect.poll(() => words(page, 'Measure the hall')).toBe(`${composed}${before}Measure the hall`)
    })
  }

  test('keeps what somebody else saved into the word being composed', async ({ page }) => {
    await open(page)
    const input = await ime(page)
    await select(page, 'who is doing', 53, 5)
    await input.compose('にほんご')
    await page.evaluate(`${harness}.typeElsewhere('who is doing', 53, 'Go', 5)`)
    await input.commit('日本語')
    await expect.poll(() => words(page, 'who is')).toContain('日本語')
    expect(await words(page, 'who is')).toContain('Go')
    // Theirs is on the screen once the composition is over, and the line still takes typing.
    await expect(page.locator('rich-text', { hasText: 'who is' })).toContainText('Go')
    await page.keyboard.type('qq', { delay: 10 })
    await expect.poll(() => words(page, 'who is')).toContain('日本語qq')
  })

  test('keeps the link of a word it changes part of', async ({ page }) => {
    await open(page)
    await page.evaluate(`${harness}.format('summer', { link: 'https://elsewhere.example/' })`)
    const input = await ime(page)
    await select(page, 'before the', 35, 3)
    await input.compose('é')
    await input.commit('é')
    await expect.poll(async () => (await line(page, 'who is')).find((d) => d.attributes?.link)?.insert).toBe('séer')
  })
})
