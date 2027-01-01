/**
 * What a phone's keyboard, clipboard and older web view need of the notes editor, on the development page. Each is
 * stood in for here: an Android keyboard names no key, its web view refuses the clipboard and drops the selection
 * at Cut, and it is older than the browsers the editor was written for.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'

interface Harness {
  text(): string
  undo(): void
  redo(): void
  mount(mode?: 'page' | 'canvas', readOnly?: boolean): void
}

const harness = () => (window as unknown as { notesEditor: Harness }).notesEditor

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/dev/notes-editor.html${query}`)
  await expect(page.locator('editor-host')).toBeVisible()
  await page.locator('editor-host').evaluate((host) => (host as unknown as { updateComplete: Promise<unknown> }).updateComplete)
}

const text = (page: Page) => page.evaluate(`(${harness})().text()`) as Promise<string>

async function writeLine(page: Page, words: string): Promise<void> {
  await page.locator('affine-paragraph rich-text').last().click()
  await page.keyboard.type(words, { delay: 10 })
  await expect.poll(() => text(page)).toContain(words)
}

test('a change is undone and done again from outside the editor, and not on a read-only note', async ({ page }) => {
  await open(page, '?empty=1')
  await writeLine(page, 'Words to take back')
  await page.evaluate(`(${harness})().undo()`)
  await expect.poll(() => text(page)).not.toContain('take back')
  await page.evaluate(`(${harness})().redo()`)
  await expect.poll(() => text(page)).toContain('Words to take back')
  await page.evaluate(`(${harness})().mount('page', true)`)
  await page.evaluate(`(${harness})().undo()`)
  expect(await text(page)).toContain('Words to take back')
})

test('a slash typed by a keyboard that names no key opens the menu', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'Playwright\u2019s Firefox gives inserted text as composed text')
  await open(page, '?empty=1')
  await writeLine(page, 'x')
  await page.keyboard.press('Backspace')
  // As Android sends it: a key with no name, then the text.
  await page.evaluate(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true, composed: true })))
  await page.keyboard.insertText('/')
  await expect(page.locator('affine-slash-menu icon-button').first()).toBeVisible()
})

test('spaces are kept where the browser does not know how the editor asks for it', async ({ page }) => {
  await open(page, '?empty=1')
  await writeLine(page, 'trailing ')
  const kept = await page.locator('[data-v-text]').last().evaluate((span: HTMLElement) => {
    // Chrome before 114 and Safari before 17.4 drop this property as they read it.
    span.style.removeProperty('white-space-collapse')
    return getComputedStyle(span).whiteSpace
  })
  expect(kept).toBe('break-spaces')
})

test('Cut takes the words where the clipboard is refused and the selection is dropped at once', async ({ page, browserName }) => {
  await page.addInitScript(() => {
    navigator.clipboard.write = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))
  })
  await open(page, '?empty=1')
  await writeLine(page, 'keep this word')
  for (let i = 0; i < 'word'.length; i++) await page.keyboard.press('Shift+ArrowLeft')
  await page.evaluate(() => {
    // Android's own Cut closes its selection as soon as it has been pressed.
    window.addEventListener('cut', () => setTimeout(() => getSelection()!.collapseToEnd()), { capture: true, once: true })
  })
  // The editor hears of a selection a moment after the browser has it.
  await page.waitForTimeout(500)
  await page.keyboard.press('ControlOrMeta+x')
  await expect.poll(() => text(page)).not.toContain('word')
  // Headless WebKit on Linux pastes nothing from the keyboard, so there the clipboard is not read back.
  if (browserName === 'webkit') return
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(() => text(page)).toContain('keep this word')
})

test('the canvas draws its cards where Promise.withResolvers is missing', async ({ page }) => {
  await page.addInitScript(() => {
    delete (Promise as { withResolvers?: unknown }).withResolvers
  })
  await open(page, '?mode=canvas')
  await expect(page.locator('affine-edgeless-note').getByText('Spring plan')).toBeVisible()
})

/** The desktop and mobile apps' own policy, as far as scripts go (`tauri.conf.json`). */
const APPS_SCRIPTS = "script-src 'self'; worker-src 'self' blob:"

test('code is coloured under the apps\u2019 content security policy', async ({ page }) => {
  await page.route('**/dev/notes-editor.html*', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': APPS_SCRIPTS } })
  })
  await open(page, '')
  // A keyword and a name in two colours; plain code is one.
  const colours = () => page.locator('affine-code [data-v-text]').evaluateAll((spans) => new Set(spans.map((span) => getComputedStyle(span).color)).size)
  await expect.poll(colours).toBeGreaterThan(1)
})

test('Cut and Paste work where there is no clipboard object, as over plain http', async ({ page, browserName }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }))
  await open(page, '?empty=1')
  await writeLine(page, 'keep this word')
  for (let i = 0; i < 'word'.length; i++) await page.keyboard.press('Shift+ArrowLeft')
  // The editor hears of a selection a moment after the browser has it.
  await page.waitForTimeout(500)
  await page.keyboard.press('ControlOrMeta+x')
  await expect.poll(() => text(page)).not.toContain('word')
  if (browserName === 'webkit') return
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(() => text(page)).toContain('keep this word')
})

/** What a Cut has to bring back, leaving out the empty line that is pasted over. */
const kept = (page: Page) =>
  page.evaluate(() => (window as unknown as { notesEditor: { kept(): string[] } }).notesEditor.kept().filter((one) => one !== 'affine:paragraph|text||||||').sort())

/** What the editor holds as selected. It hears of the browser's selection, and of a key, a moment later. */
const selected = (page: Page) =>
  page.locator('editor-host').evaluate((host) => {
    const { std } = host as unknown as { std: { selection: { value: { type: string }[] } } }
    return std.selection.value.map((one) => one.type).join()
  })

const caretInto = async (page: Page, words: Locator) => {
  await words.click()
  await expect.poll(() => selected(page)).toBe('text')
}

/** Each key once the one before has been heard. */
const selectBlocks = async (page: Page, from: Locator, ...keys: string[]) => {
  await caretInto(page, from)
  for (const key of ['Escape', ...keys]) {
    await page.keyboard.press(key)
    await expect.poll(() => selected(page)).not.toContain('text')
    await page.waitForTimeout(200)
  }
}

const lastLine = (page: Page) => page.locator('affine-paragraph rich-text').last()

const CUTS = [
  ['ticked and unticked tasks', '', (page: Page) => selectBlocks(page, page.locator('rich-text', { hasText: 'Order the paint' }), 'Shift+ArrowDown')],
  ['a picture', '', (page: Page) => selectBlocks(page, lastLine(page), 'ArrowUp', 'ArrowUp')],
  ['a file', '', (page: Page) => selectBlocks(page, lastLine(page), 'ArrowUp')],
  ['everything on the canvas', '?mode=canvas', async (page: Page) => {
    await page.mouse.click(20, 400)
    await page.keyboard.press('ControlOrMeta+a')
    await expect.poll(() => selected(page)).toContain('surface')
  }],
] as const

for (const way of ['over plain http', 'where the write is refused'] as const) {
  for (const [what, query, select] of CUTS) {
    test(`Cut and Paste bring back ${what} ${way}`, async ({ page, browserName }) => {
      test.skip(browserName === 'webkit', 'Headless WebKit on Linux pastes nothing from the keyboard')
      await page.addInitScript((http) => {
        if (http) {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
          delete (window as { ClipboardItem?: unknown }).ClipboardItem
        } else navigator.clipboard.write = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))
      }, way === 'over plain http')
      await open(page, query)
      // The sample's last block, waited for.
      if (!query) await expect(page.locator('affine-attachment')).toContainText('shopping-list')
      else await expect(page.locator('affine-edgeless-note').getByText('Spring plan')).toBeVisible()
      const before = await kept(page)
      await select(page)
      await page.keyboard.press('ControlOrMeta+x')
      await expect.poll(async () => (await kept(page)).length).toBeLessThan(before.length)
      if (!query) await caretInto(page, lastLine(page))
      await page.waitForTimeout(300)
      await page.keyboard.press('ControlOrMeta+v')
      await expect.poll(() => kept(page)).toEqual(before)
    })
  }
}

test('a picture that cannot be put on the clipboard is not taken for written', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.write = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))
  })
  await open(page, '?empty=1')
  // Cut deletes what it cut only once this resolves.
  const written = await page.locator('editor-host').evaluate(async (host) => {
    const { std } = host as unknown as { std: { clipboard: { writeToClipboard(make: () => Record<string, unknown>): Promise<void> } } }
    return std.clipboard.writeToClipboard(() => ({ 'image/png': new Blob(['x'], { type: 'image/png' }) })).then(() => 'written', () => 'refused')
  })
  expect(written).toBe('refused')
})
