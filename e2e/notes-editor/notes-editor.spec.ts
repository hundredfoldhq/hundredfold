/**
 * The notes editor in a real browser, on the development page (`packages/web/dev/notes-editor.html`): it opens as
 * a page and as a canvas, takes typing, makes every block a note can hold and no other, leaves nothing behind
 * when it is taken away, asks no other site for anything, and opens no tab.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { EDITOR_ROOTS } from '../../packages/web/src/lib/notes-editor/styles/roots'

/** What the development page puts on `window.notesEditor`. */
interface Harness {
  mount(mode?: 'page' | 'canvas', readOnly?: boolean): void
  unmount(): void
  blocks(): string[]
  text(): string
  doc: {
    getMap(name: string): Map<string, Map<string, unknown>>
    on(event: 'update', handler: () => void): void
    _observers: Map<string, Set<unknown>>
  }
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
/** What the editor showed outside the places its styles reach, which `roots.ts` lists. */
let stray: string[]

const ROOTS = EDITOR_ROOTS.join(', ')

/** Runs in the page, from before anything of it does: tells of each thing added that shows and is under no root. */
function watchForStrays(roots: string) {
  const describe = (element: Element) =>
    element.tagName.toLowerCase() + [...element.classList].map((name) => `.${name}`).join('') + [...element.attributes].filter((one) => one.name.startsWith('data-')).map((one) => `[${one.name}]`).join('')
  new MutationObserver((records) => {
    for (const { target, addedNodes } of records) {
      if (target instanceof Element && target.closest(roots)) continue
      for (const node of addedNodes) {
        // Gone again already: measured and thrown away without being drawn.
        if (!(node instanceof HTMLElement || node instanceof SVGElement) || !node.isConnected || node.closest(roots)) continue
        if (node.matches('html, head, body, script, link, meta, title, style, #editor')) continue
        // Draws nothing of its own: an unseen helper, or the carrier a drag preview is put in.
        if (!node.checkVisibility({ visibilityProperty: true }) || node.matches('[data-pdnd-honey-pot]')) continue
        if (node.children.length > 0 && [...node.children].every((child) => child.matches(roots))) continue
        void (window as unknown as { strayed(what: string): Promise<void> }).strayed(`${describe(node)} in ${target instanceof Element ? describe(target) : target.nodeName}`)
      }
    }
  }).observe(document, { childList: true, subtree: true })
}

test.beforeEach(async ({ page, baseURL, browserName }) => {
  errors = []
  outside = []
  tabs = []
  stray = []
  await page.exposeFunction('strayed', (what: string) => stray.push(what))
  await page.addInitScript(watchForStrays, ROOTS)
  page.on('popup', (popup) => tabs.push(popup.url()))
  page.on('pageerror', (error) => errors.push(error.message))
  // The editor catches much of what goes wrong inside it and only says so on the console.
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  // The whole context's requests, so that a worker's or another tab's are seen too.
  page.context().on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(baseURL!) && !url.startsWith('data:') && !url.startsWith('blob:')) outside.push(url)
  })
  // The file blocks would otherwise open the system's own picker, which a test cannot fill in.
  await page.addInitScript(() => {
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker
  })
  // Nor, in WebKit as it is driven here, what an input's `showPicker` opens: it is told of a `click` only.
  if (browserName === 'webkit') {
    await page.addInitScript(() => {
      delete (HTMLInputElement.prototype as { showPicker?: unknown }).showPicker
    })
  }
})

test.afterEach(() => {
  expect(errors).toEqual([])
  expect(outside).toEqual([])
  expect(tabs).toEqual([])
  expect(stray).toEqual([])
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

/**
 * Waits until the caret is in some text. A click into text, or one that makes a card, puts it there a frame or more
 * later, and what is typed or pasted before then is lost, or taken as the canvas's key for a tool.
 */
const caretInText = (page: Page) =>
  page.waitForFunction(() => {
    const at = document.getSelection()?.anchorNode
    return !!(at instanceof Element ? at : at?.parentElement)?.closest('rich-text')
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

/** Pastes what a browser would put on the clipboard, into whatever has the focus. */
const paste = (page: Page, data: Record<string, string>) =>
  page.evaluate((data) => {
    const clipboard = new DataTransfer()
    for (const [kind, value] of Object.entries(data)) clipboard.setData(kind, value)
    const event = new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true })
    // Firefox drops what a script hands the event, and would paste nothing.
    Object.defineProperty(event, 'clipboardData', { value: clipboard })
    document.activeElement!.dispatchEvent(event)
  }, data)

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
  await writeOnLastLine(page, 'First ')
  await paste(page, { 'text/html': '<p>from a page</p><img src="https://pictures.example/cat.png">', 'text/plain': 'from a page' })
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('from a page')
  await writeOnLastLine(page, ' then ')
  await paste(page, { 'text/plain': '![dog](https://pictures.example/dog.png) and words' })
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('and words')
  // The check after each test finds any request that left, once a fetch has had time to start.
  await page.waitForTimeout(1500)
})

test('pasted content that holds a part left out keeps its words', async ({ page }) => {
  await page.route(/youtube|\.example/, (route) => route.abort())
  // Everything written in the note, table cells among it.
  const words = () =>
    page.evaluate(() =>
      [...window.notesEditor.doc.getMap('blocks').values()]
        .flatMap((block) => [...(block as Map<string, unknown>).keys()].filter((key) => key === 'prop:text' || key.endsWith('.text')).map((key) => String(block.get(key))))
        .join('\n'),
    )
  const cases: [Record<string, string>, string[]][] = [
    [{ 'text/plain': 'Sums $x^2$ here\n\n$$\ny=1\n$$' }, ['$x^2$', 'y=1']],
    [{ 'text/plain': 'A claim[^1]\n\n[^1]: the small print' }, ['claim[^1]', 'the small print']],
    [{ 'text/plain': '> [!NOTE]\n> a callout line' }, ['a callout line']],
    [{ 'text/plain': 'See [[Other page]] and ask @someone' }, ['[[Other page]]', '@someone']],
    [{ 'text/plain': 'Watch [this film](https://www.youtube.com/watch?v=abc) now' }, ['this film']],
    [
      { 'text/html': '<table><tbody><tr><td>a cell</td></tr></tbody></table><iframe src="https://elsewhere.example/v"></iframe><div class="callout">boxed words</div>' },
      ['a cell', 'boxed words'],
    ],
  ]
  for (const [data, kept] of cases) {
    await open(page, '?empty=1')
    await writeOnLastLine(page, 'Then ')
    await paste(page, data)
    for (const piece of kept) await expect.poll(words).toContain(piece)
  }
})

test('a note that points elsewhere asks nobody, and offers to open no file', async ({ page }) => {
  await page.route(/\.example|workers\.dev/, (route) => route.abort())
  await open(page, '?held=1')
  // Hidden by the rule its id is written into, which therefore still finds the block and does nothing besides.
  await expect(page.getByText('A folded part')).toBeVisible()
  await expect(page.getByText('folded away')).toBeHidden()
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
  await caretInText(page)
  await type(page, 'a card')
  await expect.poll(async () => (await blocks(page)).filter((block) => block === 'note')).toHaveLength(2)
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('a card')
})

/** What a menu or a toolbar offers: the names of the entries on screen, sorted, as their order is not the point. */
const offered = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((items) =>
    items
      .filter((item) => item.getClientRects().length > 0)
      .map((item) => {
        const tip = (item as unknown as { tooltip?: unknown }).tooltip
        return item.getAttribute('data-testid') ?? item.getAttribute('aria-label') ?? (typeof tip === 'string' ? tip : item.textContent!.trim())
      })
      .sort(),
  )

const sorted = (names: string[]) => [...names].sort()
/** A toolbar's buttons and the entries of its More menu. */
const only = (buttons: string[], more: string[]) => ({ buttons: sorted(buttons), more: sorted(more) })

/** The floating toolbar of what is selected: its buttons, then what its More menu holds. */
async function toolbarOffers(page: Page): Promise<{ buttons: string[]; more: string[] }> {
  const bar = page.locator('affine-toolbar-widget editor-toolbar')
  await expect(bar).toBeVisible()
  const buttons = await offered(page, 'affine-toolbar-widget editor-toolbar editor-icon-button')
  await bar.locator('editor-menu-button[aria-label="More menu"]').click()
  await expect(page.locator('affine-toolbar-widget editor-menu-action').filter({ visible: true }).first()).toBeVisible()
  return { buttons, more: await offered(page, 'affine-toolbar-widget editor-menu-action') }
}

/** Adds a file or a picture to the canvas from the card tool's menu, and leaves the pointer tool on. */
async function addToCanvas(page: Page, entry: 'Image' | 'File', file: { name: string; mimeType: string; buffer: Buffer }) {
  await open(page, '?empty=1&mode=canvas')
  await page.locator('edgeless-note-senior-button edgeless-toolbar-button').click()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('edgeless-note-menu edgeless-tool-icon-button').nth(entry === 'Image' ? 0 : 2).click()
  await (await chooser).setFiles(file)
}

const HEADINGS = ['Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Heading 5', 'Heading 6']
const LISTS = ['Bulleted List', 'Numbered List', 'To-do List']

test('the slash menu and the card menu offer what a note can hold and nothing else', async ({ page }) => {
  await open(page, '?empty=1')
  await writeOnLastLine(page, 'Offered ')
  await type(page, '/')
  const menu = page.locator('affine-slash-menu')
  await expect(menu.getByTestId('Table')).toBeVisible()
  // A submenu is drawn outside the menu's element, with entries of the same class.
  const entries = '.slash-menu-item'
  expect(await offered(page, entries)).toEqual(
    sorted([
      'Text', ...HEADINGS.slice(0, 3), 'Other Headings', 'Code Block', 'Quote', 'Divider', ...LISTS,
      'Bold', 'Italic', 'Underline', 'Strikethrough', 'Table', 'Image', 'Attachment',
      'Today', 'Tomorrow', 'Yesterday', 'Now', 'Move Up', 'Move Down', 'Copy', 'Duplicate', 'Delete',
    ]),
  )
  await menu.getByTestId('Other Headings').hover()
  await expect(page.getByTestId('Heading 6').filter({ visible: true }).first()).toBeVisible()
  const withSubMenu = new Set(await offered(page, entries))
  expect([...withSubMenu].filter((name) => name.startsWith('Heading'))).toEqual(HEADINGS)
  // The 27 above and the three headings the submenu adds.
  expect(withSubMenu.size).toBe(30)

  await open(page, '?empty=1&mode=canvas')
  const tool = page.locator('edgeless-note-senior-button')
  // The button's own picture: a card with text and one with a heading, and none with a link.
  await expect(tool.locator('.link')).toHaveCSS('display', 'none')
  await tool.locator('edgeless-toolbar-button').click()
  await expect
    .poll(() => offered(page, 'edgeless-note-menu edgeless-tool-icon-button'))
    .toEqual(sorted(['Image', 'File', 'Text', ...HEADINGS, 'Code Block', 'Quote', ...LISTS]))
})

const COPIES = ['copy', 'duplicate']
const ORDER = ['create-frame', 'bring-to-front', 'bring-forward', 'send-backward', 'send-to-back', ...COPIES]

test('no toolbar offers a link card, an embedded view, a database or a file to open', async ({ page }) => {
  await page.route(/\.example|workers\.dev/, (route) => route.abort())
  await open(page, '?held=1')
  await page.getByText('a page elsewhere').hover()
  expect(await toolbarOffers(page)).toEqual(only(['copy-link', 'edit', 'More'], ['remove-link', 'delete']))

  await open(page)
  await page.getByText('What we want to finish').click({ clickCount: 3 })
  expect(await toolbarOffers(page)).toEqual(
    only(['bold', 'code', 'italic', 'link', 'strike', 'underline', 'Conversions', 'highlight', 'More'], [...COPIES, 'delete']),
  )

  await open(page)
  await page.locator('affine-image img').click()
  expect(await toolbarOffers(page)).toEqual(only(['download', 'caption', 'More'], [...COPIES, 'delete']))

  await open(page)
  // The first click on a page puts the caret on it; the next takes the card.
  await page.locator('affine-attachment').click()
  await page.locator('affine-attachment').click()
  expect(await toolbarOffers(page)).toEqual(only(['Rename', 'replace', 'download', 'caption', 'More'], [...COPIES, 'refresh', 'delete']))

  await addToCanvas(page, 'Image', { name: 'dot.png', mimeType: 'image/png', buffer: PIXEL })
  expect(await toolbarOffers(page)).toEqual(only(['download', 'caption', 'draw-connector', 'lock', 'More'], [...ORDER, 'reload', 'delete']))

  await addToCanvas(page, 'File', { name: 'paper.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') })
  await page.locator('affine-edgeless-attachment').click()
  expect(await toolbarOffers(page)).toEqual(only(['replace', 'download', 'caption', 'draw-connector', 'lock', 'Card style', 'More'], [...ORDER, 'reload', 'delete']))

  await open(page, '?mode=canvas')
  // A shape, which names no choice of typeface.
  await page.mouse.click(770, 110)
  expect(await toolbarOffers(page)).toEqual(
    only(['Switch shape type', 'Color', 'Text color', 'Font style', 'Font size', 'Alignment', 'draw-connector', 'lock', 'More'], [...ORDER, 'delete']),
  )

  await open(page, '?mode=canvas')
  await page.locator('affine-frame-title').click()
  expect(await toolbarOffers(page)).toEqual(only(['rename', 'ungroup', 'Background', 'draw-connector', 'lock', 'More'], [...ORDER, 'delete']))

  await open(page, '?mode=canvas')
  await page.mouse.click(829, 230)
  expect(await toolbarOffers(page)).toEqual(
    only(['Stroke style', 'Start point style', 'flip-direction', 'End point style', 'Shape', 'text', 'lock', 'More'], [...ORDER, 'delete']),
  )
})

/** Drags the arrow at the right of the selected shape out to empty canvas, which opens a panel of things to make there. */
async function dragArrowOut(page: Page): Promise<void> {
  await page.mouse.click(770, 110)
  const arrows = page.locator('edgeless-auto-complete .edgeless-auto-complete-arrow-wrapper')
  await expect(arrows.first()).toBeVisible()
  const boxes = await Promise.all((await arrows.all()).map((arrow) => arrow.boundingBox()))
  const right = boxes.filter((box) => box !== null).sort((a, b) => b.x - a.x)[0]
  await page.mouse.move(right.x + right.width / 2, right.y + right.height / 2)
  await page.mouse.down()
  await page.mouse.move(1150, 650, { steps: 10 })
  await page.mouse.up()
  await expect(page.locator('edgeless-auto-complete-panel')).toBeAttached()
}

test('the panel at the end of a dragged arrow offers no loose text', async ({ page }) => {
  await open(page, '?mode=canvas')
  await dragArrowOut(page)
  expect(await offered(page, 'edgeless-auto-complete-panel edgeless-tool-icon-button')).toEqual(
    sorted(['Square', 'Ellipse', 'Diamond', 'Triangle', 'Rounded rectangle', 'Note', 'Frame', 'RoundedRect']),
  )
})

/** How many groups are on the canvas, and how many things are locked. */
const groupsAndLocks = (page: Page) =>
  page.evaluate(() => {
    const surface = [...window.notesEditor.doc.getMap('blocks').values()].find((block) => block.get('sys:flavour') === 'affine:surface')!
    const elements = [...(surface.get('prop:elements') as { get(key: 'value'): Map<string, Map<string, unknown>> }).get('value').values()]
    return { groups: elements.filter((element) => element.get('type') === 'group').length, locked: elements.filter((element) => element.get('lockedBySelf')).length }
  })

test('locking two things locks each and makes no group of them', async ({ page }) => {
  await open(page, '?mode=canvas')
  await page.mouse.click(770, 110)
  await page.keyboard.down('Shift')
  await page.mouse.click(770, 330)
  await page.keyboard.up('Shift')
  await page.keyboard.press('Control+g')
  await page.locator('affine-toolbar-widget editor-toolbar').getByTestId('lock').click()
  await expect.poll(() => groupsAndLocks(page)).toEqual({ groups: 0, locked: 2 })
})

/** Every link written in a note's text. */
const links = (page: Page) =>
  page.evaluate(() =>
    [...window.notesEditor.doc.getMap('blocks').values()].flatMap((block) => {
      const text = block.get('prop:text') as { toDelta?(): { insert: string; attributes?: { link?: string } }[] } | undefined
      return (text?.toDelta?.() ?? []).filter((piece) => piece.attributes?.link).map((piece) => [piece.insert, piece.attributes!.link])
    }),
  )

test('a web address pasted on a canvas is kept, as a card holding a link', async ({ page }) => {
  await page.route(/\.example|example\.com/, (route) => route.abort())
  await open(page, '?empty=1&mode=canvas')
  await page.mouse.click(1150, 700)
  await paste(page, { 'text/plain': 'https://elsewhere.example/a?b=1' })
  await expect.poll(() => links(page)).toEqual([['https://elsewhere.example/a?b=1', 'https://elsewhere.example/a?b=1']])
  expect((await blocks(page)).filter((block) => block === 'note')).toHaveLength(2)

  // Without its scheme it is still a link to the site, not to a page of this one.
  await page.keyboard.press('Escape')
  await paste(page, { 'text/plain': 'example.com' })
  await expect.poll(() => links(page)).toContainEqual(['example.com', 'https://example.com'])

  // Into the text of a card it goes as text does, and makes no other card.
  await open(page, '?mode=canvas')
  // The first click takes the card, the next goes into its text.
  const line = (await page.getByText('Measure the hall').boundingBox())!
  await page.mouse.click(200, 135)
  await expect(page.locator('affine-toolbar-widget editor-toolbar')).toBeVisible()
  await page.mouse.click(line.x + line.width / 2, line.y + line.height / 2)
  await expect(page.locator('affine-note-mask .affine-note-mask').first()).toBeHidden()
  await caretInText(page)
  await paste(page, { 'text/plain': 'https://elsewhere.example/b' })
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('https://elsewhere.example/b')
  expect((await blocks(page)).filter((block) => block === 'note')).toHaveLength(1)
  await page.waitForTimeout(1000)
})

test('nothing offers to draw by hand, a shape or connector stored that way included', async ({ page }) => {
  await open(page, '?mode=canvas')
  await page.evaluate(() => {
    const surface = [...window.notesEditor.doc.getMap('blocks').values()].find((block) => block.get('sys:flavour') === 'affine:surface')!
    const elements = [...(surface.get('prop:elements') as { get(key: 'value'): Map<string, Map<string, unknown>> }).get('value').values()]
    for (const element of elements) {
      if (element.get('type') === 'shape') element.set('shapeStyle', 'Scribbled')
      if (element.get('type') === 'connector') element.set('rough', true)
    }
  })
  await page.mouse.click(770, 110)
  expect((await toolbarOffers(page)).buttons).toEqual(
    sorted(['Switch shape type', 'Color', 'Text color', 'Font style', 'Font size', 'Alignment', 'draw-connector', 'lock', 'More']),
  )
  await open(page, '?mode=canvas')
  await page.mouse.click(829, 230)
  expect((await toolbarOffers(page)).buttons).toEqual(
    sorted(['Stroke style', 'Start point style', 'flip-direction', 'End point style', 'Shape', 'text', 'lock', 'More']),
  )

  // The menus of the two tools.
  for (const [tool, entries] of [
    ['edgeless-shape-tool-button', ['Square', 'Ellipse', 'Diamond', 'Triangle', 'Rounded rectangle']],
    ['edgeless-connector-tool-button', ['Curve', 'Elbowed', 'Straight']],
  ] as const) {
    await open(page, '?empty=1&mode=canvas')
    await page.locator(tool).click({ position: { x: 20, y: 10 } })
    await expect.poll(() => offered(page, 'edgeless-slide-menu edgeless-tool-icon-button, edgeless-connector-menu edgeless-tool-icon-button')).toEqual(sorted([...entries]))
  }
})

/** The words of the first card's blocks, in their order. */
const cardWords = (page: Page) =>
  page.evaluate(() => {
    const blocks = window.notesEditor.doc.getMap('blocks')
    const card = [...blocks.values()].find((block) => block.get('sys:flavour') === 'affine:note')!
    const children = card.get('sys:children') as { toArray(): string[] }
    return children.toArray().map((id) => String((blocks.get(id) as Map<string, unknown>).get('prop:text') ?? ''))
  })

/** Takes a block by the handle that shows beside it and lets it go at `to`. */
async function dragByHandle(page: Page, block: Locator, to: { x: number; y: number }): Promise<void> {
  const at = (await block.boundingBox())!
  const [x, y] = [at.x + at.width / 3, at.y + at.height / 2]
  await page.mouse.move(x, y, { steps: 5 })
  // The editor takes a pointer that moves across and down at once to be on its way elsewhere, and shows no handle.
  // Whether the way here was such a move depends on where the pointer came from, so the last step goes one way.
  await page.mouse.move(x + 2, y)
  const handle = page.locator('affine-drag-handle-widget .affine-drag-handle-container')
  await expect(handle).toBeVisible()
  const from = (await handle.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2, { steps: 5 })
  await page.mouse.down()
  await page.mouse.move(from.x + 20, from.y + 30, { steps: 5 })
  await page.mouse.move(to.x, to.y, { steps: 20 })
  // Where it will land is drawn before it may be let go.
  await expect(page.locator('affine-drop-indicator').first()).toBeAttached()
  await page.mouse.up()
}

/**
 * Goes into the text of the first card of the canvas the development page opens. The first click takes the card, and
 * the next goes into it, which lifts the sheet that lies over a card that is only taken. Until then it offers no
 * handle and takes no words.
 */
async function intoFirstCard(page: Page): Promise<void> {
  await page.mouse.click(200, 135)
  await expect(page.locator('affine-toolbar-widget editor-toolbar')).toBeVisible()
  await page.mouse.click(200, 135)
  await expect(page.locator('affine-note-mask .affine-note-mask').first()).toBeHidden()
}

test('a block is moved by dragging its handle, on a page and out of a card', async ({ page }) => {
  await open(page)
  const block = (words: string) => page.locator('affine-list, affine-paragraph').filter({ hasText: words }).last()
  const above = async (words: string) => {
    const box = (await block(words).boundingBox())!
    return { x: box.x + 30, y: box.y + 2 }
  }
  const order = async (...words: string[]) => (await cardWords(page)).filter((text) => words.includes(text))

  await dragByHandle(page, block('Fill the cracks'), await above('Order the paint'))
  await expect.poll(() => order('Order the paint', 'Fill the cracks')).toEqual(['Fill the cracks', 'Order the paint'])
  await dragByHandle(page, block('Measure twice, cut once.'), await above('This week'))
  await expect.poll(() => order('This week', 'Measure twice, cut once.')).toEqual(['Measure twice, cut once.', 'This week'])

  await open(page, '?mode=canvas')
  await intoFirstCard(page)
  await dragByHandle(page, block('This week'), { x: 1000, y: 700 })
  await expect.poll(async () => (await blocks(page)).filter((kind) => kind === 'note')).toHaveLength(2)
  expect(await cardWords(page)).not.toContain('This week')
})

test('a file the note says to show embedded is a card all the same', async ({ page }) => {
  await open(page)
  await expect(page.locator('affine-attachment')).toContainText('shopping-list.txt')
  await page.evaluate(() => {
    const blocks = window.notesEditor.doc.getMap('blocks')
    const file = [...blocks.values()].find((block) => (block as Map<string, unknown>).get('sys:flavour') === 'affine:attachment') as Map<string, unknown>
    file.set('prop:type', 'application/pdf')
    file.set('prop:embed', true)
  })
  await page.waitForTimeout(1500)
  await expect(page.locator('affine-attachment')).toContainText('shopping-list.txt')
  await expect(page.locator('iframe, object, embed, video, audio')).toHaveCount(0)
})

test('nothing left out of a note can be reached by a key', async ({ page }) => {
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
  await page.keyboard.press('Control+g')
  await page.waitForTimeout(500)
  expect(await drawn(page)).not.toContain('group')
  await toolbar.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByTestId('duplicate').or(toolbar.getByText('Duplicate')).first()).toBeVisible()
  await expect(page.getByText(/linked doc|group section/i)).toHaveCount(0)
  await expect(toolbar.getByRole('button', { name: 'Group', exact: true })).toHaveCount(0)

  // On a page, the key that would turn the selected block into a linked document.
  await open(page)
  await page.getByText('Measure twice, cut once.').click()
  await page.keyboard.press('Escape')
  const before = await blocks(page)
  await page.keyboard.press('Control+Shift+L')
  await page.waitForTimeout(1000)
  expect(await blocks(page)).toEqual(before)
  await expect(page.locator('affine-modal, affine-notification-center, dialog')).toHaveCount(0)

  // Typed, what would make maths or a link to another document is only text.
  for (const typed of ['$$ x', 'sums $x$ and $$y$$ ', '[[words]] ']) {
    await open(page, '?empty=1')
    await lastLine(page).click()
    await type(page, typed)
    await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain(typed)
    expect((await blocks(page)).filter((block) => !['page', 'surface', 'note', 'paragraph:text'].includes(block))).toEqual([])
  }

  // Nor do brackets typed twice around selected words, which would turn them into a linked document.
  await open(page, '?empty=1')
  await lastLine(page).click()
  await type(page, 'see this')
  for (let count = 0; count < 4; count++) await page.keyboard.press('Shift+ArrowLeft')
  // The editor hears of a selection, and of what a bracket did to it, a moment after the key.
  for (let count = 0; count < 2; count++) {
    await page.waitForTimeout(500)
    await page.keyboard.press('[')
  }
  await expect.poll(() => page.evaluate(() => window.notesEditor.text())).toContain('see [[this]]')
})

test('a mind map that a note holds can be added to by no key or button', async ({ page }) => {
  await open(page, '?empty=1&mode=canvas')
  await page.mouse.click(1100, 100)
  for (const y of [200, 450]) {
    await page.keyboard.press('Escape')
    await page.keyboard.press('s')
    await page.mouse.move(800, y)
    await page.mouse.down()
    await page.mouse.move(950, y + 100, { steps: 8 })
    await page.mouse.up()
  }
  await expect.poll(() => drawn(page)).toEqual(['shape', 'shape'])

  // No note can make one here, so it goes into the shared document as another writer would store it.
  await page.evaluate(() => {
    type Entries = Map<string, unknown> & { new (): Map<string, unknown> }
    const surface = [...window.notesEditor.doc.getMap('blocks').values()].find((block) => block.get('sys:flavour') === 'affine:surface')!
    const elements = (surface.get('prop:elements') as { get(key: 'value'): Map<string, Map<string, unknown>> }).get('value')
    const YMap = elements.constructor as unknown as Entries
    const [root, leaf] = [...elements.keys()]
    const children = new YMap()
    children.set(root, { index: 'a0' })
    children.set(leaf, { index: 'a1', parent: root })
    const mindmap = new YMap()
    for (const [key, value] of Object.entries({ id: 'stored-map', type: 'mindmap', index: 'a9', seed: 1, children, layoutType: 0, style: 1 })) mindmap.set(key, value)
    elements.set('stored-map', mindmap)
  })
  await expect.poll(() => drawn(page)).toEqual(['mindmap', 'shape', 'shape'])

  await page.keyboard.press('Escape')
  await page.mouse.click(875, 500)
  const buttons = page.locator('edgeless-auto-complete .edgeless-auto-complete-arrow-wrapper.mindmap')
  await expect(buttons.first()).toBeAttached()
  for (const button of await buttons.all()) await expect(button).toBeHidden()
  for (const key of ['Tab', 'Enter']) {
    await page.keyboard.press(key)
    await page.waitForTimeout(500)
    expect(await drawn(page)).toEqual(['mindmap', 'shape', 'shape'])
  }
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

/** How many colours the code block's text is drawn in: one when nothing is highlighted. */
const codeColours = (page: Page) =>
  page.locator('affine-code rich-text [data-v-text="true"]').evaluateAll((pieces) => new Set(pieces.map((piece) => getComputedStyle(piece).color)).size)

test('code is highlighted in the languages the app knows, and another keeps its name', async ({ page }) => {
  await open(page)
  const language = (name?: string) =>
    page.evaluate((name) => {
      const blocks = window.notesEditor.doc.getMap('blocks')
      const code = [...blocks.values()].find((block) => (block as Map<string, unknown>).get('sys:flavour') === 'affine:code') as Map<string, unknown>
      if (name !== undefined) code.set('prop:language', name)
      return code.get('prop:language')
    }, name)
  await expect.poll(() => codeColours(page)).toBeGreaterThan(1)

  // Opened again, as a note written elsewhere would be.
  await language('cobol')
  await page.evaluate(() => window.notesEditor.mount('page'))
  await expect(page.locator('affine-code')).toContainText('const area')
  await expect.poll(() => codeColours(page)).toBe(1)
  await page.waitForTimeout(1000)
  expect(await language()).toBe('cobol')

  // A short name is read as the language it stands for.
  await language('py')
  await expect.poll(() => codeColours(page)).toBeGreaterThan(1)
})

test('a read-only note is changed by no key, pointer, paste or drop', async ({ page }) => {
  // Any write to the note at all, one that leaves it as it was among them.
  const watch = () =>
    page.evaluate(() => {
      const counter = window as unknown as { written: number }
      counter.written = 0
      window.notesEditor.doc.on('update', () => counter.written++)
    })
  const written = () => page.evaluate(() => (window as unknown as { written: number }).written)
  const drag = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(...from)
    await page.mouse.down()
    await page.mouse.move(...to, { steps: 8 })
    await page.mouse.up()
  }
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key)
  }
  const EDITING_KEYS = ['Delete', 'Backspace', 'Enter', 'Tab', 'x']

  await open(page, '?readonly=1')
  await watch()
  await page.getByText('Measure the hall').click({ clickCount: 3 })
  await press(...EDITING_KEYS, 'Control+d', 'Control+b', 'Control+x', 'Control+z')
  await paste(page, { 'text/plain': 'pasted words' })
  await page.waitForTimeout(500)
  expect(await written()).toBe(0)

  await page.evaluate(() => window.notesEditor.mount('canvas', true))
  await expect(page.locator('affine-edgeless-root')).toBeVisible()
  // A frame's title, which opens its editor on a double-click.
  await page.locator('affine-frame-title').dblclick()
  await press('x', 'Enter')
  // A card, a shape, then everything.
  await page.mouse.dblclick(200, 135)
  await press(...EDITING_KEYS)
  await press('Escape')
  await page.mouse.click(770, 110)
  await press('ArrowRight', 'Control+d', ...EDITING_KEYS)
  await page.mouse.click(1150, 700)
  await press('Control+a', 'ArrowLeft', 'Shift+ArrowDown', 'f', 'Control+g', '[', 'Delete')
  // Dragging: a shape, a card, a corner of the selection, and then with the keys of the tools first.
  await drag([770, 110], [650, 150])
  await drag([300, 600], [350, 650])
  await page.mouse.click(770, 110)
  await drag([908, 163], [960, 200])
  for (const key of ['p', 'e', 's', 'c', 'f', 'n']) {
    await press('Escape', key)
    await drag([700, 700], [800, 750])
    await drag([770, 110], [780, 420])
  }
  await page.mouse.click(1150, 700)
  await paste(page, { 'text/plain': 'https://elsewhere.example/a' })
  await page.evaluate(() => {
    const files = new DataTransfer()
    files.items.add(new File(['x'], 'dropped.txt', { type: 'text/plain' }))
    const target = document.elementFromPoint(1100, 750)!
    for (const kind of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(kind, { dataTransfer: files, bubbles: true, cancelable: true, clientX: 1100, clientY: 750 }))
  })
  await page.waitForTimeout(500)
  expect(await written()).toBe(0)
})

/** Opens each drop-down of the floating toolbar, one at a time. Returns how many there were. */
async function openEveryDropDown(page: Page): Promise<number> {
  const buttons = page.locator('affine-toolbar-widget editor-toolbar editor-menu-button').filter({ visible: true })
  await expect(buttons.first()).toBeVisible()
  const count = await buttons.count()
  for (let index = 0; index < count; index++) {
    await buttons.nth(index).click()
    await expect(buttons.nth(index).locator('editor-menu-content[data-show]')).toBeVisible()
    await buttons.nth(index).click()
    await expect(buttons.nth(index).locator('editor-menu-content[data-show]')).toHaveCount(0)
  }
  return count
}

/** The theme's variables are set on each root, so whatever was put outside the editor has them too. */
async function expectThemed(target: Locator): Promise<void> {
  await expect.poll(() => target.evaluate((element) => getComputedStyle(element).getPropertyValue('--affine-primary-color').trim())).not.toBe('')
}

/** Drags `from` out to `to`, looks at what is on screen on the way, and lets go. */
async function dragOut(page: Page, from: Locator, to: [number, number], meanwhile: () => Promise<void> = async () => {}): Promise<void> {
  const box = (await from.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y - 40, { steps: 5 })
  await page.mouse.move(...to, { steps: 10 })
  await meanwhile()
  await page.mouse.up()
}

// What each opens is checked after the test: nothing may show outside the roots.
test('every menu, pop-up and tip of a page opens inside the places the styles reach', async ({ page }) => {
  await page.route(/\.example|workers\.dev/, (route) => route.abort())
  await open(page)

  await page.getByText('What we want to finish').click({ clickCount: 3 })
  expect(await openEveryDropDown(page)).toBeGreaterThanOrEqual(2)
  await page.locator('affine-toolbar-widget editor-toolbar editor-icon-button[data-testid="bold"]').hover()
  await expectThemed(page.locator('.blocksuite-portal').last())

  // The link's own pop-up.
  await open(page, '?held=1')
  await page.getByText('a page elsewhere').hover()
  await page.locator('affine-toolbar-widget editor-toolbar').getByTestId('edit').click()
  await expect(page.locator('link-popup input').first()).toBeVisible()

  // A code block's own toolbar, its list of languages and its menu.
  await open(page, '?empty=1')
  await lastLine(page).click()
  await type(page, '``` ')
  await page.locator('affine-code').hover()
  await page.getByTestId('lang-button').click()
  await expect(page.locator('affine-filterable-list')).toBeVisible()
  await expectThemed(page.locator('.blocksuite-portal').filter({ has: page.locator('affine-filterable-list') }))
  await page.keyboard.press('Escape')
  await page.mouse.click(5, 5)
  await page.locator('affine-code').hover()
  await page.locator('affine-code editor-icon-button[data-testid="more"], editor-icon-button.code-toolbar-button.more').first().click()
  await expect(page.locator('.more-popup-menu')).toBeVisible()

  // A table: the menus of a column and of a row, and the tip shown while more are dragged out.
  await open(page)
  const cell = page.locator('affine-table-cell').nth(1)
  for (const handle of ['drag-column-handle', 'drag-row-handle']) {
    await cell.hover()
    await page.getByTestId(handle).filter({ visible: true }).first().click()
    await expect(page.locator('affine-menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('affine-menu')).toHaveCount(0)
  }

  // The tip the table puts on the body while rows are dragged out.
  await open(page)
  await page.locator('affine-table-cell').last().hover()
  const addRow = (await page.getByTestId('add-row-button').boundingBox())!
  await page.mouse.move(addRow.x + addRow.width / 2, addRow.y + addRow.height / 2)
  await page.mouse.down()
  await page.mouse.move(addRow.x + addRow.width / 2, addRow.y + addRow.height / 2 + 5)
  await expect(page.locator('.notes-editor-float')).toBeVisible()
  await expectThemed(page.locator('.notes-editor-float'))
  await page.mouse.up()

  // A picture's toolbar, and the line its caption is written in.
  await open(page)
  await page.locator('affine-image img').click()
  await openEveryDropDown(page)
  await page.locator('affine-toolbar-widget editor-toolbar').getByTestId('caption').click()
  await expect(page.locator('affine-image block-caption-editor textarea, affine-image block-caption-editor input').first()).toBeVisible()
})

test('every menu, toolbar and drag preview of a canvas opens inside the places the styles reach', async ({ page }) => {
  await open(page, '?mode=canvas')
  // A shape, a connector, a frame and a card, each with its toolbar's drop-downs.
  for (const select of [() => page.mouse.click(770, 110), () => page.mouse.click(829, 230), () => page.locator('affine-frame-title').click(), () => page.mouse.click(200, 135)]) {
    await open(page, '?mode=canvas')
    await select()
    await openEveryDropDown(page)
  }

  // The zoom bar's list.
  // At this width it is a button that opens them.
  await open(page, '?mode=canvas')
  await page.locator('zoom-bar-toggle-button .toggle-button').click()
  await expect(page.locator('.blocksuite-portal edgeless-zoom-toolbar')).toBeVisible()

  // Each tool's menu, and what is dragged from one onto the canvas.
  await open(page, '?empty=1&mode=canvas')
  for (const tool of ['edgeless-default-tool-button', 'edgeless-pen-tool-button', 'edgeless-eraser-tool-button', 'edgeless-connector-tool-button', 'edgeless-frame-tool-button']) {
    await page.locator(tool).click({ position: { x: 20, y: 10 } })
    await page.keyboard.press('Escape')
  }
  await page.locator('edgeless-shape-tool-button').click({ position: { x: 20, y: 10 } })
  await expect(page.locator('edgeless-slide-menu edgeless-tool-icon-button').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await dragOut(page, page.locator('edgeless-shape-tool-button'), [600, 400], async () => {
    // What is dragged comes with a `<style>` of its own, which is held like the rest.
    const itsStyle = () => page.evaluate(() => [...document.querySelectorAll('style')].map((style) => style.textContent!).find((text) => text.includes('transition-wrapper')))
    await expect.poll(itsStyle).toContain(':where(.human-note')
  })
  await expect.poll(() => drawn(page)).toContain('shape')
  await page.locator('edgeless-note-senior-button edgeless-toolbar-button').click()
  await expect(page.locator('edgeless-note-menu')).toBeVisible()
  // A card's words, taken by their handle and dragged over the canvas.
  await open(page, '?mode=canvas')
  await intoFirstCard(page)
  await dragByHandle(page, page.locator('affine-list, affine-paragraph').filter({ hasText: 'This week' }).last(), { x: 1000, y: 700 })
})

/** Splits a selector list at its own commas, not at those inside brackets. */
const SPLIT_SELECTORS = `(list) => {
  const parts = []
  let depth = 0, from = 0
  for (let i = 0; i < list.length; i++) {
    if ('(['.includes(list[i])) depth++
    else if (')]'.includes(list[i])) depth--
    else if (list[i] === ',' && depth === 0) { parts.push(list.slice(from, i)); from = i + 1 }
  }
  parts.push(list.slice(from))
  return parts.map((part) => part.trim())
}`

/** Every selector of the page's stylesheets that are not the app's or the development page's own. */
const editorSelectors = (page: Page) =>
  page.evaluate((split) => {
    const parts = (0, eval)(split) as (list: string) => string[]
    const found: string[] = []
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSKeyframesRule) continue
        if (rule instanceof CSSStyleRule) found.push(...parts(rule.selectorText))
        // Nested rules, and the rules of `@media` and its like.
        const nested = (rule as { cssRules?: CSSRuleList }).cssRules
        if (nested) walk(nested)
      }
    }
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      const owner = sheet.ownerNode as HTMLElement | null
      if (owner && owner.hasAttribute('data-page-style')) continue
      walk(sheet.cssRules)
    }
    return found
  }, SPLIT_SELECTORS)

test('every rule the editor puts on the page is held inside it, and none stays when it goes', async ({ page }) => {
  await open(page, '?manual=1')
  // What is there before any editor: the app's stylesheet and the development page's own.
  await page.evaluate(() => document.querySelectorAll('link[rel="stylesheet"], style').forEach((one) => one.setAttribute('data-page-style', '')))
  expect(await editorSelectors(page)).toEqual([])

  for (const mode of ['page', 'canvas'] as const) {
    await page.evaluate((mode) => window.notesEditor.mount(mode), mode)
    await expect(page.locator(mode === 'page' ? 'affine-table' : 'affine-frame-title')).toBeVisible()
    const selectors = await editorSelectors(page)
    expect(selectors.length).toBeGreaterThan(100)
    expect(selectors.filter((selector) => !selector.includes(':where(.human-note') && !selector.startsWith(':host') && !selector.includes('::slotted'))).toEqual([])
    // The table's are written by `@emotion/css`, which would leave them on the page.
    if (mode === 'page') expect(selectors.some((selector) => selector.startsWith('.notes-editor-'))).toBe(true)
  }

  await page.evaluate(() => window.notesEditor.unmount())
  expect(await editorSelectors(page)).toEqual([])
  await expect(page.locator('style:not([data-page-style]), link[rel="stylesheet"]:not([data-page-style])')).toHaveCount(0)
})

/**
 * Every element of the editor, those in shadow roots among them, with what the browser computes for it. Sizes and
 * places are left out, which follow from the rest.
 */
const editorStyles = (page: Page) =>
  page.evaluate(() => {
    const found: { name: string; tag: string; style: Record<string, string> }[] = []
    const walk = (element: Element) => {
      // A change of style may have set off a transition, which would be read part of the way through.
      for (const animation of element.getAnimations()) {
        if (animation instanceof CSSTransition) animation.finish()
        else {
          animation.pause()
          animation.currentTime = 0
        }
      }
      if (!element.matches('style, script, svg *')) {
        const style = getComputedStyle(element)
        const follows = /^(width|height|inline-size|block-size|top|right|bottom|left|inset.*|perspective-origin|transform-origin|d|x|y)$/
        found.push({
          name: `${element.localName}.${element.classList[0] ?? ''}`,
          tag: element.localName,
          style: Object.fromEntries([...style].filter((name) => !name.startsWith('--') && !follows.test(name)).map((name) => [name, style.getPropertyValue(name)])),
        })
      }
      for (const child of [...(element.shadowRoot?.children ?? []), ...element.children]) walk(child)
    }
    walk(document.querySelector('.human-note')!)
    return found
  })

/**
 * Takes the app's rules out of its stylesheet and leaves its variables: its colours and faces. Its light or dark and
 * its scrollbars stay too, which are meant to reach the editor, and the scrollbars change the width it has.
 */
const leaveOnlyTheme = (page: Page) =>
  page.evaluate(() => {
    const bare = (rule: CSSRule) => {
      if (!(rule instanceof CSSStyleRule) || rule.selectorText.includes('-scrollbar')) return
      for (const name of [...rule.style].filter((name) => !/^(--|color-scheme$|scrollbar-)/.test(name))) rule.style.removeProperty(name)
    }
    const strip = (rules: CSSRuleList) => {
      for (const rule of rules) {
        bare(rule)
        const nested = (rule as { cssRules?: CSSRuleList }).cssRules
        if (nested && !(rule instanceof CSSKeyframesRule)) strip(nested)
      }
    }
    for (const sheet of document.styleSheets) if (sheet.href) strip(sheet.cssRules)
  })

/**
 * What the app's own global styles are meant to change inside the editor. Anything else they change is a difference
 * between the editor in the app and the editor alone that nobody chose.
 */
function meant({ tag, style }: Read[number], property: string): boolean {
  // The app's type, which a note is set in like the rest of the app.
  if (/^(font-size|line-height|font-family|tab-size|text-rendering|-webkit-font-smoothing|-moz-osx-font-smoothing|-webkit-text-size-adjust|-moz-text-size-adjust|text-size-adjust|-webkit-tap-highlight-color)$/.test(property)) return true
  // The app's reset gives every element a solid border of no width, so a border's style and colour change and nothing is drawn.
  const side = property.match(/^border-(top|right|bottom|left|block-start|block-end|inline-start|inline-end)-(style|color)$/)
  if (side && parseFloat(style[`border-${side[1]}-width`] ?? '0') === 0) return true
  // And it resets these, as it does everywhere: a table's borders meet with no space in its cells, a picture is a
  // block no wider than its place, and pictures and drawings sit on the middle of a line.
  // Only a table draws by it, and everything inside one inherits it.
  if (property === 'border-collapse') return true
  if (['td', 'th'].includes(tag) && property.startsWith('padding-')) return true
  if (tag === 'img' && ['display', 'max-width', 'max-inline-size'].includes(property)) return true
  if (['img', 'svg', 'canvas', 'video'].includes(tag) && property === 'vertical-align') return true
  // A divider's line takes the editor's colour. The app also resets the space and text colour around it, which the
  // editor centres away and never draws with.
  if (tag === 'hr') return /^(margin-|color$|caret-color|outline-color|column-rule-color|text-decoration-color|text-emphasis-color|-webkit-text-(fill|stroke)-color)/.test(property)
  // The editor's own element is sized with its borders, like everything else.
  return property === 'box-sizing'
}

type Read = Awaited<ReturnType<typeof editorStyles>>

/** What differs between the editor in the app and alone that the app is not meant to change, each said once. */
function unmeant(withApp: Read, alone: Read): string[] {
  const lines = withApp.flatMap((one, index) =>
    Object.entries(one.style)
      .filter(([property, value]) => value !== alone[index].style[property] && !meant(one, property))
      .map(([property, value]) => `${one.name} { ${property}: ${alone[index].style[property]} -> ${value} }`),
  )
  return [...new Set(lines)]
}

test('the app\u2019s global styles change the editor only as meant', async ({ page }) => {
  for (const query of ['', '?dark=1', '?mode=canvas', '?mode=canvas&dark=1']) {
    await open(page, query)
    // The last of the sample to be drawn: the code, once it is highlighted, or the canvas's frame.
    await expect(page.locator(query.includes('canvas') ? 'affine-frame-title' : 'affine-code [data-v-text="true"]').first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const withApp = await editorStyles(page)
    await leaveOnlyTheme(page)
    const alone = await editorStyles(page)
    expect(alone.map((one) => one.name)).toEqual(withApp.map((one) => one.name))
    expect(unmeant(withApp, alone)).toEqual([])
  }
})
