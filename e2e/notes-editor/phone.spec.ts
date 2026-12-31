/**
 * What a phone's keyboard, clipboard and older web view need of the notes editor, on the development page. Each is
 * stood in for here: an Android keyboard names no key, its web view refuses the clipboard and drops the selection
 * at Cut, and it is older than the browsers the editor was written for.
 */
import { expect, test, type Page } from '@playwright/test'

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
