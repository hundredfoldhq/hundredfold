/**
 * The notes editor in a real browser, on the development page (`packages/web/dev/notes-editor.html`): it opens as
 * a page and as a canvas, takes typing, makes every block a note can hold and no other, leaves nothing behind
 * when it is taken away, asks no other site for anything, and opens no tab.
 */
import { expect, test, type Page } from '@playwright/test'

/** What the development page puts on `window.notesEditor`. */
interface Harness {
  mount(mode?: 'page' | 'canvas', readOnly?: boolean): void
  unmount(): void
  blocks(): string[]
  text(): string
  doc: { getMap(name: string): Map<string, Map<string, unknown>>; _observers: Map<string, Set<unknown>> }
}

declare global {
  interface Window {
    notesEditor: Harness
  }
}

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

let errors: string[]
let outside: string[]
let tabs: string[]

test.beforeEach(async ({ page, baseURL }) => {
  errors = []
  outside = []
  tabs = []
  page.on('popup', (popup) => tabs.push(popup.url()))
  page.on('pageerror', (error) => errors.push(error.message))
  // The whole context's requests, so that a worker's or another tab's are seen too.
  page.context().on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(baseURL!) && !url.startsWith('data:') && !url.startsWith('blob:')) outside.push(url)
  })
  // The file blocks would otherwise open the system's own picker, which a test cannot fill in.
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker
  })
})

test.afterEach(() => {
  expect(errors).toEqual([])
  expect(outside).toEqual([])
  expect(tabs).toEqual([])
})

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(`/dev/notes-editor.html${query}`)
  await page.waitForFunction(() => window.notesEditor !== undefined)
  if (query.includes('manual=1')) return
  await expect(page.locator('editor-host')).toBeVisible()
  // Its widgets, the slash menu among them, attach after it shows. Keys typed before that are only text.
  await page.locator('editor-host').evaluate((host) => (host as unknown as { updateComplete: Promise<unknown> }).updateComplete)
}

const blocks = (page: Page) => page.evaluate(() => window.notesEditor.blocks().map((block) => block.replace('affine:', '')))

/** The canvas's own items, which are not blocks: shapes, connectors and pen strokes. */
const drawn = (page: Page) =>
  page.evaluate(() => {
    const surface = [...window.notesEditor.doc.getMap('blocks').values()].find((block) => block.get('sys:flavour') === 'affine:surface')!
    const elements = surface.get('prop:elements') as { get(key: 'value'): Map<string, Map<string, unknown>> }
    return [...elements.get('value').values()].map((element) => String(element.get('type'))).sort()
  })

async function type(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text, { delay: 10 })
}

async function slash(page: Page, name: string): Promise<void> {
  await type(page, `/${name}`)
  // The menu's own element has no size; its entries are what shows.
  await expect(page.locator('affine-slash-menu icon-button').first()).toBeVisible()
  await page.keyboard.press('Enter')
}

const lastLine = (page: Page) => page.locator('affine-paragraph rich-text').last()

/**
 * Clicks into the last line and types `words` there, which puts it in a state to take `/`. The slash menu listens for
 * the caret to move, which it may not yet do for a key pressed right after a click.
 */
async function writeOnLastLine(page: Page, words: string): Promise<void> {
  await lastLine(page).click()
  await type(page, words)
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain(words)
}

test('the page and the canvas both open, light and dark', async ({ page }) => {
  for (const query of ['', '?dark=1']) {
    await open(page, query)
    await expect(page.getByText('What we want to finish before the summer')).toBeVisible()
    await expect(page.locator('affine-table')).toBeVisible()
    await expect(page.locator('affine-image img')).toBeVisible()
    await page.evaluate(() => window.notesEditor.mount('canvas'))
    await expect(page.locator('affine-edgeless-root')).toBeVisible()
    await expect(page.locator('affine-frame-title')).toHaveText('Jobs')
  }
})

test('typing is kept in the document, and a read-only note takes none', async ({ page }) => {
  await open(page, '?empty=1')
  await lastLine(page).click()
  await type(page, 'Words that stay')
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('Words that stay')

  await page.evaluate(() => window.notesEditor.mount('page', true))
  await page.getByText('Words that stay').click()
  await type(page, 'and these do not')
  expect(await page.evaluate(() => window.notesEditor.text())).not.toContain('and these')
})

test('each block of a page can be made', async ({ page }) => {
  await open(page, '?empty=1')
  await lastLine(page).click()
  for (const line of ['# Title', 'Plain words']) {
    await type(page, line)
    await page.keyboard.press('Enter')
  }
  // A second Enter on an empty item leaves the list.
  for (const line of ['- a bullet', '1. a number', '[] a task', '> a quote']) {
    await type(page, line)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
  }
  await type(page, '--- ')
  await type(page, '``` ')
  await expect(page.locator('affine-code')).toBeVisible()
  await type(page, 'let a = 1')

  // A code block keeps Enter for itself, so the next ones start from a fresh line after it.
  await page.keyboard.press('Control+Enter')
  await slash(page, 'table')
  await expect(page.locator('affine-table')).toBeVisible()

  for (const [name, file] of [
    ['image', { name: 'dot.png', mimeType: 'image/png', buffer: PIXEL }],
    ['attachment', { name: 'words.txt', mimeType: 'text/plain', buffer: Buffer.from('words') }],
  ] as const) {
    await writeOnLastLine(page, ` with ${name} `)
    const chooser = page.waitForEvent('filechooser')
    await slash(page, name)
    await (await chooser).setFiles(file)
    await expect(page.locator(name === 'image' ? 'affine-image' : 'affine-attachment')).toBeVisible()
  }

  const made = await blocks(page)
  for (const block of ['paragraph:h1', 'paragraph:text', 'list:bulleted', 'list:numbered', 'list:todo', 'paragraph:quote', 'divider', 'code', 'table', 'image']) {
    expect(made).toContain(block)
  }
  expect(made.some((block) => block.startsWith('attachment'))).toBe(true)
})

test('a picture named in pasted text is not fetched from anywhere', async ({ page }) => {
  await page.route(/pictures\.example|workers\.dev/, (route) => route.abort())
  await open(page, '?empty=1')
  await lastLine(page).click()
  const paste = (data: Record<string, string>) =>
    page.evaluate((data) => {
      const clipboard = new DataTransfer()
      for (const [kind, value] of Object.entries(data)) clipboard.setData(kind, value)
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
    }, data)
  await paste({ 'text/html': '<p>from a page</p><img src="https://pictures.example/cat.png">', 'text/plain': 'from a page' })
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('from a page')
  await lastLine(page).click()
  await paste({ 'text/plain': '![dog](https://pictures.example/dog.png) and words' })
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('and words')
  // The check after each test finds any request that left, once a fetch has had time to start.
  await page.waitForTimeout(1500)
})

test('a note that points elsewhere asks nobody, and offers to open no file', async ({ page }) => {
  await page.route(/\.example|workers\.dev/, (route) => route.abort())
  await open(page, '?held=1')
  const link = page.getByText('a page elsewhere')
  await link.hover()
  await expect(page.locator('affine-toolbar-widget editor-toolbar')).toBeVisible()

  for (const block of ['affine-image', 'affine-attachment']) {
    for (const one of await page.locator(block).all()) {
      await one.click()
      await one.dblclick()
    }
  }
  await page.locator('affine-attachment').click()
  await expect(page.locator('affine-toolbar-widget editor-toolbar')).toBeVisible()
  await expect(page.locator('affine-toolbar-widget').getByText(/^open|new tab/i)).toHaveCount(0)

  await page.evaluate(() => window.notesEditor.mount('canvas'))
  await expect(page.locator('affine-edgeless-root')).toBeVisible()
  await page.mouse.click(1150, 700)
  await page.keyboard.press('Control+a')
  await page.waitForTimeout(1500)
})

test('each thing on a canvas can be made, one for each action', async ({ page }) => {
  await open(page, '?empty=1&mode=canvas')
  const drag = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(...from)
    await page.mouse.down()
    await page.mouse.move(...to, { steps: 8 })
    await page.mouse.up()
  }
  const tool = async (key: string) => {
    await page.keyboard.press('Escape')
    await page.keyboard.press(key)
  }
  await page.mouse.click(1100, 100)
  await tool('s')
  await drag([850, 150], [1000, 250])
  await tool('s')
  await drag([850, 450], [1000, 550])
  await tool('c')
  await drag([925, 250], [925, 450])
  await tool('p')
  await drag([700, 650], [850, 700])
  await expect.poll(() => drawn(page)).toEqual(['brush', 'connector', 'shape', 'shape'])

  await tool('f')
  await drag([800, 100], [1100, 620])
  await expect.poll(() => blocks(page)).toContain('frame')

  await tool('n')
  await page.mouse.click(150, 550)
  await type(page, 'a card')
  await expect.poll(async () => (await blocks(page)).filter((block) => block === 'note')).toHaveLength(2)
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('a card')
})

test('nothing left out of a note is offered or can be reached by a key', async ({ page }) => {
  await open(page, '?empty=1')
  await writeOnLastLine(page, 'Offered ')
  await type(page, '/')
  const menu = page.locator('affine-slash-menu')
  await expect(menu.getByTestId('Table')).toBeVisible()
  const offered = await menu.locator('icon-button[data-testid], affine-menu-button[data-testid]').evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')!))
  expect(offered.filter((name) => /database|kanban|mind|template|embed|link|youtube|github|figma|loom|callout|latex|equation|group/i.test(name))).toEqual([])
  await page.keyboard.press('Escape')

  await open(page, '?mode=canvas')
  await page.mouse.click(1150, 500)
  // Every shortcut of the canvas, among them those of the tools that are not there.
  for (const key of ['v', 't', 'c', 'h', 'n', 'p', 'Shift+P', 'e', 'k', 'f', '-', '@', 'Shift+S', 'l', 'm', 'Control+g', 'Tab', 'Enter']) {
    await page.keyboard.press(key)
    await page.keyboard.press('Escape')
  }
  await page.keyboard.press('Control+a')
  const toolbar = page.locator('affine-toolbar-widget editor-toolbar')
  await expect(toolbar).toBeVisible()
  await toolbar.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByTestId('duplicate').or(toolbar.getByText('Duplicate')).first()).toBeVisible()
  await expect(page.getByText(/linked doc|group section/i)).toHaveCount(0)
  await expect(toolbar.getByRole('button', { name: 'Group', exact: true })).toHaveCount(0)
})

/** What an editor could leave behind: listeners, elements, and observers on the note, which outlives it. */
async function leftovers(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const listeners: Record<string, string[]> = {}
  for (const target of ['window', 'document', 'document.body', 'document.documentElement']) {
    const { result } = await cdp.send('Runtime.evaluate', { expression: target })
    const found = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId! })
    listeners[target] = found.listeners.map((listener) => listener.type).sort()
  }
  await cdp.detach()
  const rest = await page.evaluate(() => {
    const { doc } = window.notesEditor
    const blocks = doc.getMap('blocks') as unknown as { _dEH: { l: unknown[] }; _eH: { l: unknown[] } }
    return {
      elements: document.getElementsByTagName('*').length,
      observers: Object.fromEntries([...doc._observers].map(([name, set]) => [name, set.size])),
      blockObservers: blocks._dEH.l.length + blocks._eH.l.length,
    }
  })
  return { listeners, ...rest }
}

async function mountAndUnmount(page: Page, mode: 'page' | 'canvas'): Promise<void> {
  await page.evaluate((mode) => window.notesEditor.mount(mode), mode)
  await expect(page.locator(mode === 'page' ? 'affine-page-root' : 'affine-edgeless-root')).toBeVisible()
  await page.evaluate(() => window.notesEditor.unmount())
  await expect(page.locator('editor-host')).toHaveCount(0)
}

test('twenty mounts leave no listener, element or observer behind', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Listeners are listed through the Chrome debugging protocol')
  await open(page, '?manual=1')
  // The first of each mode brings in what is kept for good: the elements' definitions and their stylesheets.
  await mountAndUnmount(page, 'page')
  await mountAndUnmount(page, 'canvas')
  const before = await leftovers(page)
  for (let i = 0; i < 20; i++) await mountAndUnmount(page, i % 2 ? 'canvas' : 'page')
  expect(await leftovers(page)).toEqual(before)
})

test('it can be taken away at once, and after its element has gone', async ({ page }) => {
  await open(page, '?manual=1')
  await page.evaluate(async () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
    for (const mode of ['page', 'canvas'] as const) {
      window.notesEditor.mount(mode)
      window.notesEditor.unmount()
      window.notesEditor.mount(mode)
      await settle()
      const element = document.getElementById('editor')!
      const parent = element.parentNode!
      element.remove()
      window.notesEditor.unmount()
      window.notesEditor.unmount()
      parent.append(element)
      await settle()
    }
  })
  await expect(page.locator('editor-host')).toHaveCount(0)
})
