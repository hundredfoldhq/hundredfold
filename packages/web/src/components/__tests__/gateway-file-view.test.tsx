import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GatewayFileView } from '../gateway-file-view'
import { DocView } from '../chat/doc-view'
import { installGatewayTransport, type GatewayTransport } from '@/lib/gateway-transport'
import { HIGHLIGHT_LIMIT_BYTES, HIGHLIGHT_LIMIT_LINES, TEXT_LIMIT_BYTES } from '@/lib/gateway-file-kind'
import { NATIVE_MAX_RESPONSE_BYTES } from '@/platform/native-bridge'
import { probeGatewayFile } from '@/lib/gateway-file-probe'
import { clearGalleries, rememberGallery } from '@/lib/gateway-gallery'

vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'light' }) }))
vi.mock('@/components/markdown-view', () => ({
  MarkdownView: ({ content }: { content: string }) => <div data-testid="rendered-markdown">{content}</div>,
  SyntaxHighlighter: ({ children, language, wrapLongLines }: { children: string; language: string; wrapLongLines?: boolean }) => <pre data-testid="highlighted" data-language={language} data-wrap={String(Boolean(wrapLongLines))}>{children}</pre>,
  oneDark: {},
  oneLight: {},
}))

const requests: string[] = []
/** Every request as `METHOD path`, to tell a HEAD from a body read. */
const calls: string[] = []
/** The `Range` header of each request that sent one, to tell a bounded read from a whole one. */
const ranges: string[] = []
let respond: (path: string, method: string) => Response
let restore: (() => void) | null = null

function transport(): GatewayTransport {
  return {
    profile: { id: 'browser:http://localhost', origin: 'http://localhost' },
    httpUrl: (path) => `http://localhost${path}`,
    socketUrl: (path) => `ws://localhost${path}`,
    openSocket: () => { throw new Error('unused') },
    request: async (path, init) => { requests.push(path); const range = new Headers(init?.headers).get('range'); if (range) ranges.push(range); calls.push(`${init?.method ?? 'GET'} ${path}`); return respond(path, init?.method ?? 'GET') },
    navigate: () => {},
  }
}

const served = (body: BlobPart, type: string, headers: Record<string, string> = {}) => new Response(body, { status: 200, headers: { 'content-type': type, ...headers } })
const file = (name: string, id = 'f1') => ({ url: `/api/files/${id}`, name })

beforeEach(() => {
  requests.length = 0
  calls.length = 0
  ranges.length = 0
  restore = installGatewayTransport(transport())
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:test/1')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})
afterEach(() => {
  restore?.()
  vi.restoreAllMocks()
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
})

/** Nothing fetched may ever be framed: these are the elements that would run it in the app's origin. */
function expectNoFramedContent(container: HTMLElement) {
  for (const tag of ['iframe', 'object', 'embed', 'script', 'frame']) expect(container.querySelector(tag), tag).toBeNull()
}

/** The picture inside the viewer is shown by the shared image viewer: wheel, pinch, drag, double tap, keys, buttons. */
describe('the gateway file viewer zooms a picture', () => {
  async function picture(natural?: { natural: number; drawn: number }) {
    respond = () => served('png', 'image/png')
    render(<GatewayFileView file={file('shot.png')} embedded />)
    const image = (await screen.findByTestId('gateway-file-image')) as HTMLImageElement
    // jsdom has no layout: say where the picture is drawn, so a press can be on it or beside it.
    image.getBoundingClientRect = () => ({ left: 0, right: 400, top: 0, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON: () => ({}) })
    if (natural) {
      Object.defineProperty(image, 'naturalWidth', { configurable: true, value: natural.natural })
      Object.defineProperty(image, 'offsetWidth', { configurable: true, value: natural.drawn })
    }
    // The zoom controls enable once the viewer code has loaded and handed over its handle.
    await waitFor(() => expect((screen.getByTestId('gateway-file-zoom-in') as HTMLButtonElement).disabled).toBe(false))
    return image
  }
  const zoomOf = (image: HTMLElement) => Number(image.dataset.zoom)

  it('puts the zoom controls in a row under the picture, with no background of their own', async () => {
    await picture()
    const controls = screen.getByTestId('gateway-file-zoom-controls')
    expect(controls.className).toMatch(/\bflex\b/)
    expect(controls.className).not.toMatch(/flex-col|absolute|\bbg-|shadow/)
    expect(screen.getByTestId('gateway-file-image-stage').contains(controls)).toBe(false)
    expect(controls.querySelectorAll('button')).toHaveLength(4)
  })

  it('fits the picture to start with, on the tab\'s own surface: no grey panel around it', async () => {
    const image = await picture()
    expect(image.dataset.zoom).toBe('1')
    const view = screen.getByTestId('gateway-file-view')
    expect(view.querySelector('[class*="bg-surface-secondary"], [class*="bg-[var(--bg-secondary)]"]')).toBeNull()
  })

  it('zooms with the buttons, and fit puts it back', async () => {
    const image = await picture()
    expect((screen.getByTestId('gateway-file-zoom-out') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('gateway-file-zoom-fit') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    await waitFor(() => expect(image.dataset.zoom).toBe('1.5'))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    await waitFor(() => expect(image.dataset.zoom).toBe('2'))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    await waitFor(() => expect(image.dataset.zoom).toBe('1.5'))
    fireEvent.click(screen.getByRole('button', { name: 'Fit to window' }))
    await waitFor(() => expect(image.dataset.zoom).toBe('1'))
  })

  it('goes to the picture\'s own size with Actual size: one picture pixel per screen pixel', async () => {
    const image = await picture({ natural: 4000, drawn: 1000 })
    fireEvent.load(image)
    fireEvent.click(screen.getByRole('button', { name: 'Actual size' }))
    await waitFor(() => expect(image.dataset.zoom).toBe('4'))
    fireEvent.click(screen.getByRole('button', { name: 'Fit to window' }))
    await waitFor(() => expect(image.dataset.zoom).toBe('1'))
  })

  it('leaves a picture that already fits at its own size where it is on Actual size', async () => {
    const image = await picture({ natural: 24, drawn: 24 })
    fireEvent.click(screen.getByRole('button', { name: 'Actual size' }))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(image.dataset.zoom).toBe('1')
  })

  it('zooms on the wheel, around the pointer, and keeps the page from scrolling or zooming', async () => {
    const image = await picture()
    const stage = screen.getByTestId('gateway-file-image-stage')
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: 10, clientY: 10 })
    fireEvent(stage, wheel)
    await waitFor(() => expect(zoomOf(image)).toBeGreaterThan(1))
    expect(wheel.defaultPrevented).toBe(true)
    const pinch = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120, clientX: 10, clientY: 10 })
    fireEvent(stage, pinch)
    expect(pinch.defaultPrevented).toBe(true)
  })

  it('zooms with + and -, and 0 puts it back, while the viewer has focus', async () => {
    const image = await picture()
    const stage = screen.getByTestId('gateway-file-image-stage')
    stage.focus()
    expect(document.activeElement).toBe(stage)
    fireEvent.keyDown(stage, { key: '+' })
    await waitFor(() => expect(image.dataset.zoom).toBe('1.5'))
    fireEvent.keyDown(stage, { key: '=' })
    await waitFor(() => expect(image.dataset.zoom).toBe('2'))
    fireEvent.keyDown(stage, { key: '-' })
    await waitFor(() => expect(image.dataset.zoom).toBe('1.5'))
    fireEvent.keyDown(stage, { key: '0' })
    await waitFor(() => expect(image.dataset.zoom).toBe('1'))
  })

  it('leaves keys typed elsewhere alone: a tab beside a chat must not zoom on the composer\'s "-"', async () => {
    const image = await picture()
    const elsewhere = document.createElement('textarea')
    document.body.append(elsewhere)
    elsewhere.focus()
    fireEvent.keyDown(elsewhere, { key: '+' })
    fireEvent.keyDown(window, { key: '+' })
    fireEvent.keyDown(document.body, { key: '+' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(image.dataset.zoom).toBe('1')
    elsewhere.remove()
  })

  it('zooms to 2x on one click or tap on the picture, and back to fit on the next', async () => {
    const image = await picture()
    const tap = (at = 50) => {
      fireEvent.pointerDown(image, { pointerId: 1, clientX: at, clientY: at })
      fireEvent.pointerUp(image, { pointerId: 1, clientX: at, clientY: at })
    }
    tap()
    await waitFor(() => expect(image.dataset.zoom).toBe('2'))
    tap(80)
    await waitFor(() => expect(image.dataset.zoom).toBe('1'))
  })

  it('does not take a drag, or a click on the frame beside the picture, for a click on the picture', async () => {
    const image = await picture()
    const stage = screen.getByTestId('gateway-file-image-stage')
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 700, clientY: 500 })
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 700, clientY: 500 })
    fireEvent.pointerDown(image, { pointerId: 3, clientX: 20, clientY: 20 })
    fireEvent.pointerUp(image, { pointerId: 3, clientX: 120, clientY: 20 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(image.dataset.zoom).toBe('1')
  })

  it('drags a zoomed picture without toggling the zoom, and Escape puts it back at fit', async () => {
    const image = await picture()
    fireEvent.pointerDown(image, { pointerId: 1, clientX: 50, clientY: 50 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 50, clientY: 50 })
    await waitFor(() => expect(image.dataset.zoom).toBe('2'))
    fireEvent.pointerDown(image, { pointerId: 2, clientX: 200, clientY: 200 })
    fireEvent.pointerMove(image, { pointerId: 2, clientX: 120, clientY: 160 })
    fireEvent.pointerUp(image, { pointerId: 2, clientX: 120, clientY: 160 })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(image.dataset.zoom).toBe('2')
    fireEvent.keyDown(screen.getByRole('group', { name: 'shot.png, zoom with + and -' }), { key: 'Escape' })
    await waitFor(() => expect(image.dataset.zoom).toBe('1'))
  })

  it('draws Actual size as 1:1 and presses it on a large picture, then goes back to fit on a second press', async () => {
    const image = await picture({ natural: 4000, drawn: 1000 })
    fireEvent.load(image)
    const button = screen.getByRole('button', { name: 'Actual size' }) as HTMLButtonElement
    await waitFor(() => expect(button.title).toBe('Actual size (1:1)'))
    expect(button.textContent).toBe('1:1')
    fireEvent.click(button)
    await waitFor(() => expect(image.dataset.zoom).toBe('4'))
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'))
    fireEvent.click(button)
    await waitFor(() => expect(image.dataset.zoom).toBe('1'))
  })

  it('measures 1:1 again when the frame is resized: wider than the picture, there is no larger size to go to', async () => {
    let resized: () => void = () => {}
    vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback } observe() {} disconnect() {} unobserve() {} })
    const image = await picture({ natural: 1200, drawn: 800 })
    fireEvent.load(image)
    const button = screen.getByRole('button', { name: 'Actual size' }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))
    Object.defineProperty(image, 'offsetWidth', { configurable: true, value: 1200 })
    resized()
    await waitFor(() => expect(button.disabled).toBe(true))
    expect(button.title).toBe('Already shown at its own size')
    vi.unstubAllGlobals()
  })

  it('zooms for the primary button only: a right or middle click is not a tap', async () => {
    const image = await picture()
    for (const button of [1, 2]) {
      fireEvent.pointerDown(image, { pointerId: 1, button, clientX: 50, clientY: 50 })
      fireEvent.pointerUp(image, { pointerId: 1, button, clientX: 50, clientY: 50 })
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(image.dataset.zoom).toBe('1')
  })

  it('turns Actual size off for a picture already at its own size', async () => {
    const image = await picture({ natural: 24, drawn: 24 })
    fireEvent.load(image)
    await waitFor(() => expect((screen.getByRole('button', { name: 'Actual size' }) as HTMLButtonElement).disabled).toBe(true))
  })

  it('names the stage a reader focuses to zoom: a labelled group, so its name is read out', async () => {
    const image = await picture()
    const stage = screen.getByRole('group', { name: 'shot.png, zoom with + and -' })
    expect(stage.contains(image)).toBe(true)
    expect(stage.getAttribute('tabindex')).toBe('0')
  })
})

describe('the gateway file viewer steps through the pictures opened together', () => {
  const group = [file('one.png', 'a'), file('two.png', 'b'), file('three.png', 'c')]
  beforeEach(() => clearGalleries())
  afterEach(() => clearGalleries())

  async function open(opened: { url: string; name: string }, embedded = true, onBack?: () => void) {
    respond = () => served('png', 'image/png')
    render(<GatewayFileView file={opened} embedded={embedded} onBack={onBack} />)
    await screen.findByTestId('gateway-file-image')
  }
  const shownName = () => screen.getByTestId('gateway-file-image').getAttribute('alt')

  it('opens at the picture tapped, and steps left and right through the others, wrapping at either end', async () => {
    rememberGallery(group)
    await open(group[1])
    expect(shownName()).toBe('two.png')
    expect(screen.getByTestId('gateway-file-position').textContent).toBe('2 / 3')
    fireEvent.click(screen.getByRole('button', { name: 'Previous image' }))
    await waitFor(() => expect(shownName()).toBe('one.png'))
    expect(screen.getByTestId('gateway-file-position').textContent).toBe('1 / 3')
    fireEvent.click(screen.getByRole('button', { name: 'Previous image' }))
    await waitFor(() => expect(shownName()).toBe('three.png'))
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    await waitFor(() => expect(shownName()).toBe('one.png'))
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    await waitFor(() => expect(shownName()).toBe('two.png'))
    expect(requests).toContain('/api/files/c')
  })

  it('shows no buttons and no position for a single picture, or one opened with nothing filed for it', async () => {
    await open(group[0])
    expect(screen.queryByTestId('gateway-file-prev')).toBeNull()
    expect(screen.queryByTestId('gateway-file-next')).toBeNull()
    expect(screen.queryByTestId('gateway-file-position')).toBeNull()
  })

  it('steps with the arrow keys from the picture, starts the next at fit, and leaves the arrows to a zoomed picture', async () => {
    rememberGallery(group)
    await open(group[0])
    const stage = screen.getByRole('group', { name: 'one.png, zoom with + and -' })
    await waitFor(() => expect((screen.getByTestId('gateway-file-zoom-in') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('gateway-file-zoom-in'))
    await waitFor(() => expect(screen.getByTestId('gateway-file-image').dataset.zoom).toBe('1.5'))
    fireEvent.keyDown(stage, { key: 'ArrowRight' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(shownName()).toBe('one.png')
    fireEvent.click(screen.getByTestId('gateway-file-zoom-fit'))
    await waitFor(() => expect(screen.getByTestId('gateway-file-image').dataset.zoom).toBe('1'))
    fireEvent.keyDown(stage, { key: 'ArrowRight' })
    await waitFor(() => expect(shownName()).toBe('two.png'))
    expect(screen.getByTestId('gateway-file-image').dataset.zoom).toBe('1')
    fireEvent.keyDown(screen.getByRole('group', { name: 'two.png, zoom with + and -' }), { key: 'ArrowLeft' })
    await waitFor(() => expect(shownName()).toBe('one.png'))
  })

  it('takes focus on open and keeps it through steps, so arrows pressed in turn on the focused element all land', async () => {
    rememberGallery(group)
    await open(group[0])
    const view = screen.getByTestId('gateway-file-view')
    await waitFor(() => expect(document.activeElement).toBe(view))
    const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key })
    press('ArrowRight')
    await waitFor(() => expect(shownName()).toBe('two.png'))
    await waitFor(() => expect(view.contains(document.activeElement)).toBe(true))
    press('ArrowRight')
    await waitFor(() => expect(shownName()).toBe('three.png'))
    press('ArrowLeft')
    await waitFor(() => expect(shownName()).toBe('two.png'))
    expect(view.contains(document.activeElement)).toBe(true)
  })

  it('takes focus from the tile that was tapped to open it, not only from the page', async () => {
    rememberGallery(group)
    const tile = document.createElement('button')
    document.body.append(tile)
    tile.focus()
    await open(group[0])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('gateway-file-view')))
    tile.remove()
  })

  it('leaves focus on a button the reader used to step', async () => {
    rememberGallery(group)
    await open(group[0])
    const next = screen.getByRole('button', { name: 'Next image' })
    next.focus()
    fireEvent.click(next)
    await waitFor(() => expect(shownName()).toBe('two.png'))
    expect(document.activeElement).toBe(next)
  })

  it('on the full page hears the arrows on the window, and Escape goes back', async () => {
    rememberGallery(group)
    const onBack = vi.fn()
    await open(group[0], false, onBack)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    await waitFor(() => expect(shownName()).toBe('three.png'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('swipes between pictures at fit, a phone\'s way of the buttons', async () => {
    rememberGallery(group)
    await open(group[0])
    const image = screen.getByTestId('gateway-file-image')
    fireEvent.pointerDown(image, { pointerId: 1, clientX: 300, clientY: 100 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 100, clientY: 100 })
    await waitFor(() => expect(shownName()).toBe('two.png'))
  })

  it('does not take a file that is not a picture, or one outside the group, into the steps', async () => {
    rememberGallery(group)
    await open(file('elsewhere.png', 'z'))
    expect(screen.queryByTestId('gateway-file-next')).toBeNull()
  })
})

describe('the gateway file viewer', () => {
  it('shows a picture in an <img> served by its own address, with its name, and offers Save', async () => {
    respond = () => served('png', 'image/png')
    const { container } = render(<GatewayFileView file={file('shot.png')} />)
    const image = (await screen.findByTestId('gateway-file-image')) as HTMLImageElement
    expect(image.getAttribute('src')).toBe('/api/files/f1')
    expect(screen.getByTestId('gateway-file-name').textContent).toBe('shot.png')
    expect(screen.getByTestId('gateway-file-save')).toBeTruthy()
    expectNoFramedContent(container)
  })

  it('shows an SVG only ever as an image, never as a document, whatever it contains', async () => {
    respond = () => served('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'image/svg+xml')
    const { container } = render(<GatewayFileView file={file('logo.svg')} />)
    const image = (await screen.findByTestId('gateway-file-image')) as HTMLImageElement
    expect(image.tagName).toBe('IMG')
    expectNoFramedContent(container)
    expect(container.querySelector('svg script')).toBeNull()
  })

  it('decides by the type the gateway served, not by the name', async () => {
    respond = () => served('png', 'image/png')
    render(<GatewayFileView file={file('notes.txt')} />)
    expect(await screen.findByTestId('gateway-file-image')).toBeTruthy()
  })

  it('falls back to the name when the type says nothing', async () => {
    respond = () => served('# Title', 'application/octet-stream')
    render(<GatewayFileView file={file('README.md')} />)
    expect((await screen.findByTestId('rendered-markdown')).textContent).toBe('# Title')
  })

  it('shows HTML as a page in a frame with no powers, and its source on the Source toggle', async () => {
    const page = '<!doctype html><h1>hi</h1><script>window.pwned = 1</script>'
    respond = () => served(page, 'text/html')
    const { container } = render(<GatewayFileView file={file('page.html')} />)
    const frame = (await screen.findByTestId('gateway-file-html-preview')) as HTMLIFrameElement
    // No sandbox token at all: no scripts, no same-origin, no popups, forms, downloads or top navigation.
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.hasAttribute('src')).toBe(false)
    // The file's text is the frame's whole document, under a head of ours with a policy that bars script and the network.
    const doc = frame.getAttribute('srcdoc') ?? ''
    expect(doc.startsWith('<!doctype html><meta name="referrer" content="no-referrer">')).toBe(true)
    expect(doc.endsWith('<h1>hi</h1><script>window.pwned = 1</script>')).toBe(true)
    expect(doc).toContain("default-src 'none'")
    expect(screen.getByTestId('gateway-file-html').querySelector('h1')).toBeNull()
    for (const tag of ['object', 'embed', 'script', 'frame']) expect(container.querySelector(tag), tag).toBeNull()
    expect(container.querySelectorAll('iframe')).toHaveLength(1)
    expect((window as { pwned?: number }).pwned).toBeUndefined()
    // Only the file's own bytes are in the preview: nothing is requested for it, and no token or address is in the frame.
    expect(requests).toEqual(['/api/files/f1'])
    expect(frame.outerHTML).not.toMatch(/token|authorization|blob:/i)

    // Preview / Source share the header row with the file's Save button, not a row of their own in the body.
    const header = container.querySelector('header') as HTMLElement
    expect(header.contains(screen.getByTestId('gateway-file-html-mode-preview'))).toBe(true)
    expect(header.contains(screen.getByTestId('gateway-file-html-mode-source'))).toBe(true)
    expect(screen.getByTestId('gateway-file-html').contains(screen.getByTestId('gateway-file-html-mode-source'))).toBe(false)

    fireEvent.click(screen.getByTestId('gateway-file-html-mode-source'))
    const code = await screen.findByTestId('highlighted')
    expect(code.textContent).toBe(page)
    expect(code.getAttribute('data-language')).toBe('markup')
    expect(container.querySelector('iframe')).toBeNull()
    expect(screen.getByTestId('gateway-file-html-mode-source').getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByTestId('gateway-file-html-mode-preview'))
    expect(await screen.findByTestId('gateway-file-html-preview')).toBeTruthy()
  })

  it('previews an .htm file the gateway served without a type, and keeps other text as source', async () => {
    respond = () => served('<p>old</p>', 'application/octet-stream')
    const first = render(<GatewayFileView file={file('legacy.htm')} />)
    expect(await screen.findByTestId('gateway-file-html-preview')).toBeTruthy()
    first.unmount()

    respond = () => served('<p>not a page</p>', 'text/plain')
    const second = render(<GatewayFileView file={file('notes.txt')} />)
    expect((await screen.findByTestId('highlighted')).textContent).toBe('<p>not a page</p>')
    expect(second.container.querySelector('iframe')).toBeNull()
    expect(screen.queryByTestId('gateway-file-html-mode-source')).toBeNull()
  })

  it('previews HTML in the native shell too, from one bounded read', async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    respond = (_path, method) => (method === 'HEAD' ? served('', 'text/html', { 'content-length': '12' }) : served('<b>bold</b>', 'text/html'))
    render(<GatewayFileView file={file('page.html')} />)
    const frame = (await screen.findByTestId('gateway-file-html-preview')) as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(ranges).toEqual([`bytes=0-${TEXT_LIMIT_BYTES}`])
  })

  it('lets long lines scroll rather than wrap: wrapped lines break every token apart beside line numbers on a phone', async () => {
    respond = () => served('x'.repeat(500), 'text/plain')
    render(<GatewayFileView file={file('long.log')} />)
    expect((await screen.findByTestId('highlighted')).getAttribute('data-wrap')).toBe('false')
  })

  it('shows JSON and logs as highlighted text, markdown through the markdown renderer', async () => {
    respond = () => served('{"a":1}', 'application/json')
    const json = render(<GatewayFileView file={file('data.json')} />)
    expect((await screen.findByTestId('highlighted')).getAttribute('data-language')).toBe('json')
    json.unmount()
    respond = () => served('# Hello', 'text/markdown; charset=utf-8')
    render(<GatewayFileView file={file('doc.md', 'f2')} />)
    expect((await screen.findByTestId('rendered-markdown')).textContent).toBe('# Hello')
  })

  it('makes a file card of text over a megabyte, by its declared size and by what arrived', async () => {
    respond = () => served('x', 'text/plain', { 'content-length': String(2 * 1024 * 1024) })
    const declared = render(<GatewayFileView file={file('big.log')} />)
    expect(await screen.findByTestId('gateway-file-card')).toBeTruthy()
    expect(screen.queryByTestId('highlighted')).toBeNull()
    declared.unmount()
    respond = () => served('y'.repeat(1024 * 1024 + 1), 'text/plain')
    render(<GatewayFileView file={file('big2.log', 'f2')} />)
    expect(await screen.findByTestId('gateway-file-card')).toBeTruthy()
  })

  it('makes a file card of a binary file served as text', async () => {
    respond = () => served('a\u0000b', 'text/plain')
    render(<GatewayFileView file={file('blob.txt')} />)
    expect(await screen.findByTestId('gateway-file-card')).toBeTruthy()
  })

  it('makes a card of anything else (an archive, a spreadsheet): name, type, size and Save, never a frame', async () => {
    respond = () => served(new Uint8Array(2048), 'application/zip')
    const { container } = render(<GatewayFileView file={file('spec.zip')} />)
    const card = await screen.findByTestId('gateway-file-card')
    expect(card.textContent).toContain('spec.zip')
    expect(card.textContent).toContain('application/zip')
    expect(card.textContent).toContain('2.0 KB')
    expect(screen.getAllByTestId('gateway-file-save').length).toBeGreaterThan(0)
    expectNoFramedContent(container)
  })

  it("does not say the file's name again in the body of a tab, for a card or a failure; the full page keeps both", async () => {
    respond = () => served(new Uint8Array(2048), 'application/zip')
    const tab = render(<GatewayFileView file={file('spec.zip')} embedded />)
    const card = await screen.findByTestId('gateway-file-card')
    expect(card.textContent).not.toContain('spec.zip')
    expect(card.textContent).toContain('application/zip')
    expect(card.textContent).toContain('2.0 KB')
    tab.unmount()
    respond = () => served('png', 'image/png')
    const broken = render(<GatewayFileView file={file('shot.png', 'f2')} embedded />)
    fireEvent.error(await screen.findByTestId('gateway-file-image'))
    expect(screen.getByRole('alert').textContent).toBe('This image could not be loaded.')
    broken.unmount()
    respond = () => served(new Uint8Array(2048), 'application/zip')
    render(<GatewayFileView file={file('spec.zip', 'f3')} />)
    expect((await screen.findByTestId('gateway-file-card')).textContent).toContain('spec.zip')
  })

  it("names the file as the gateway does once it has answered, not by the text of the link that opened it", async () => {
    respond = () => served('# Notes', 'text/markdown', { 'content-disposition': 'attachment; filename="release-notes.md"' })
    render(<GatewayFileView file={file('the notes')} />)
    expect((await screen.findByTestId('rendered-markdown')).textContent).toBe('# Notes')
    expect(screen.getByTestId('gateway-file-name').textContent).toBe('release-notes.md')
    expect(screen.getByTestId('gateway-file-save').getAttribute('aria-label')).toBe('Save release-notes.md')
  })

  it("uses the served name's extension to settle a type that says nothing, and keeps the link's name when none is served", async () => {
    respond = () => served('{"a":1}', 'application/octet-stream', { 'content-disposition': 'attachment; filename="data.json"' })
    const served_ = render(<GatewayFileView file={file('data')} />)
    expect((await screen.findByTestId('highlighted')).getAttribute('data-language')).toBe('json')
    served_.unmount()
    respond = () => served('png', 'image/png')
    render(<GatewayFileView file={file('shot.png', 'f9')} />)
    await screen.findByTestId('gateway-file-image')
    expect(screen.getByTestId('gateway-file-name').textContent).toBe('shot.png')
  })

  it('plays video and audio in the media players', async () => {
    respond = () => served('v', 'video/mp4')
    const video = render(<GatewayFileView file={file('clip.mp4')} />)
    expect(await screen.findByTestId('video-player')).toBeTruthy()
    video.unmount()
    respond = () => served('a', 'audio/mpeg')
    render(<GatewayFileView file={file('song.mp3', 'f2')} />)
    const audio = (await screen.findByTestId('gateway-file-audio')) as HTMLAudioElement
    expect(audio.getAttribute('src')).toBe('/api/files/f2')
  })

  it('says it cannot open a file that is gone or refused, and shows nothing of it', async () => {
    respond = () => new Response('no', { status: 404 })
    render(<GatewayFileView file={file('gone.png')} />)
    expect((await screen.findByTestId('gateway-file-error')).textContent).toContain('no longer exists')
    expect(screen.queryByTestId('gateway-file-image')).toBeNull()
  })

  it('says so when a picture fails to decode', async () => {
    respond = () => served('png', 'image/png')
    render(<GatewayFileView file={file('shot.png')} />)
    fireEvent.error(await screen.findByTestId('gateway-file-image'))
    expect(screen.getByRole('alert').textContent).toContain('shot.png could not be loaded')
  })

  it('asks the gateway for the bare address and puts no credential in any URL', async () => {
    respond = () => served('png', 'image/png')
    const { container } = render(<GatewayFileView file={file('shot.png')} />)
    await screen.findByTestId('gateway-file-image')
    expect(requests).toEqual(['/api/files/f1'])
    for (const element of container.querySelectorAll('[src],[href]')) {
      expect(`${element.getAttribute('src') ?? ''}${element.getAttribute('href') ?? ''}`).not.toMatch(/token|auth|key|secret|bearer/i)
    }
  })

  it('names the file in its header only on the full page: a tab already shows the name', async () => {
    respond = () => served('png', 'image/png')
    const tab = render(<GatewayFileView file={file('shot.png')} embedded />)
    await screen.findByTestId('gateway-file-image')
    expect(screen.getByTestId('gateway-file-name').className).toContain('sr-only')
    tab.unmount()
    render(<GatewayFileView file={file('shot.png')} />)
    await screen.findByTestId('gateway-file-image')
    expect(screen.getByTestId('gateway-file-name').className).not.toContain('sr-only')
  })

  it('has a back button only when given a way back, and an embedded view is the pane filling its parent', async () => {
    respond = () => served('png', 'image/png')
    const onBack = vi.fn()
    const full = render(<GatewayFileView file={file('shot.png')} onBack={onBack} />)
    fireEvent.click(screen.getByTestId('gateway-file-back'))
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('gateway-file-view').getAttribute('data-embedded')).toBe('false')
    full.unmount()
    render(<GatewayFileView file={file('shot.png')} embedded />)
    expect(screen.queryByTestId('gateway-file-back')).toBeNull()
    expect(screen.getByTestId('gateway-file-view').getAttribute('data-embedded')).toBe('true')
  })

  it('is what a document tab of the view kind draws', async () => {
    respond = () => served('png', 'image/png')
    render(<DocView doc={{ kind: 'view', view: file('shot.png') }} />)
    expect(await screen.findByTestId('gateway-file-image')).toBeTruthy()
  })

  it('in the native shell loads media through the transport as a blob, since the bundle cannot reach the gateway', async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    respond = () => served('png', 'image/png')
    render(<GatewayFileView file={{ url: '/api/work-items/TSK-1/attachments/wia_0123456789ab', name: 'mock.png' }} />)
    const image = (await screen.findByTestId('gateway-file-image')) as HTMLImageElement
    await waitFor(() => expect(image.getAttribute('src')).toBe('blob:test/1'))
  })
})

describe('a large text', () => {
  const plain = () => screen.getByTestId('gateway-file-plain')

  it('is highlighted with line numbers at the byte cap and below, and plain one byte over', async () => {
    respond = () => served('x'.repeat(HIGHLIGHT_LIMIT_BYTES), 'text/javascript')
    const under = render(<GatewayFileView file={file('a.js')} />)
    expect(await screen.findByTestId('highlighted')).toBeTruthy()
    expect(screen.queryByTestId('gateway-file-plain')).toBeNull()
    under.unmount()
    respond = () => served('x'.repeat(HIGHLIGHT_LIMIT_BYTES + 1), 'text/javascript')
    render(<GatewayFileView file={file('b.js', 'f2')} />)
    await screen.findByTestId('gateway-file-plain')
    expect(screen.queryByTestId('highlighted')).toBeNull()
  })

  it('counts bytes, not characters: a text of multi-byte characters under the character cap can be over the byte cap', async () => {
    const text = '\u00e9'.repeat(HIGHLIGHT_LIMIT_BYTES / 2 + 1)
    expect(text.length).toBeLessThan(HIGHLIGHT_LIMIT_BYTES)
    respond = () => served(text, 'text/plain')
    render(<GatewayFileView file={file('utf.txt')} />)
    await screen.findByTestId('gateway-file-plain')
  })

  it('is highlighted at the line cap and plain one line over', async () => {
    respond = () => served(Array.from({ length: HIGHLIGHT_LIMIT_LINES }, () => 'a').join('\n'), 'text/plain')
    const under = render(<GatewayFileView file={file('lines.txt')} />)
    expect(await screen.findByTestId('highlighted')).toBeTruthy()
    under.unmount()
    respond = () => served(Array.from({ length: HIGHLIGHT_LIMIT_LINES + 1 }, () => 'a').join('\n'), 'text/plain')
    render(<GatewayFileView file={file('lines2.txt', 'f2')} />)
    await screen.findByTestId('gateway-file-plain')
  })

  it('is one escaped text node in one <pre> with a note, whatever it contains, at the largest size the viewer reads', async () => {
    const body = '<img src=x onerror="window.pwned=1">\n'.repeat(Math.ceil(TEXT_LIMIT_BYTES / 38)).slice(0, TEXT_LIMIT_BYTES)
    respond = () => served(body, 'text/javascript')
    const { container } = render(<GatewayFileView file={file('huge.js')} />)
    const pre = await screen.findByTestId('gateway-file-plain')
    expect(pre.tagName).toBe('PRE')
    expect(pre.childNodes).toHaveLength(1)
    expect(pre.firstChild?.nodeType).toBe(Node.TEXT_NODE)
    expect(pre.textContent).toBe(body)
    expect(pre.querySelector('*')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByTestId('gateway-file-plain-note').textContent).toBe('Large file: shown without highlighting')
    expect((window as { pwned?: number }).pwned).toBeUndefined()
    expect(plain().style.whiteSpace).toBe('pre')
  })

  it('does not run the markdown renderer over a large markdown file: it is the same plain text', async () => {
    const body = '# Title\n'.repeat(HIGHLIGHT_LIMIT_LINES + 1)
    respond = () => served(body, 'text/markdown')
    render(<GatewayFileView file={file('big.md')} />)
    expect((await screen.findByTestId('gateway-file-plain')).textContent).toBe(body)
    expect(screen.queryByTestId('rendered-markdown')).toBeNull()
    expect(screen.getByTestId('gateway-file-plain-note')).toBeTruthy()
  })

  it('still renders a small markdown file as markdown', async () => {
    respond = () => served('# Small', 'text/markdown')
    render(<GatewayFileView file={file('small.md')} />)
    expect((await screen.findByTestId('rendered-markdown')).textContent).toBe('# Small')
    expect(screen.queryByTestId('gateway-file-plain')).toBeNull()
  })
})

describe('the viewer in the desktop shell, where Save writes to the Downloads folder', () => {
  const head = (type: string, headers: Record<string, string> = {}) => new Response(null, { status: 200, headers: { 'content-type': type, ...headers } })
  let saveToDownloads: ReturnType<typeof vi.fn>
  beforeEach(() => {
    saveToDownloads = vi.fn(async () => ({ fileName: 'backup (1).zip', directory: '/home/u/Downloads' }))
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'macos', saveToDownloads }
    // A macOS WebView offers the share sheet; the desktop shell must not use it.
    vi.stubGlobal('navigator', { ...navigator, canShare: () => true, share: vi.fn(async () => {}) })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('offers Save to Downloads on a card without reading the file: the shell fetches it itself', async () => {
    respond = (_path, method) => { if (method !== 'HEAD') throw new Error('the body must not be read'); return head('application/pdf', { 'content-length': '5' }) }
    render(<GatewayFileView file={file('a.pdf')} />)
    const card = await screen.findByTestId('gateway-file-card')
    expect(card.textContent).toContain("This kind of file can't be previewed here.")
    expect(calls).toEqual(['HEAD /api/files/f1'])
    const button = screen.getByRole('button', { name: 'Save a.pdf to Downloads' })
    expect(button.getAttribute('title')).toBe('Save to Downloads')
  })

  it('saves a file past the bridge limit, which the page could never hold, and says where it went', async () => {
    respond = () => head('application/zip', { 'content-length': String(NATIVE_MAX_RESPONSE_BYTES * 2) })
    render(<GatewayFileView file={file('backup.zip')} />)
    fireEvent.click(await screen.findByTestId('gateway-file-save'))
    expect((await screen.findByTestId('gateway-file-save-status')).textContent).toBe('Saved backup (1).zip to Downloads')
    expect(saveToDownloads).toHaveBeenCalledWith({ target: { origin: 'http://localhost' }, path: '/api/files/f1', fileName: 'backup.zip' })
    expect(calls).toEqual(['HEAD /api/files/f1'])
    expect(navigator.share).not.toHaveBeenCalled()
  })

  it('says so when the save fails', async () => {
    saveToDownloads.mockRejectedValue({ code: 'downloads-unavailable', message: 'x' })
    respond = () => head('application/zip', { 'content-length': '5' })
    render(<GatewayFileView file={file('backup.zip')} />)
    fireEvent.click(await screen.findByTestId('gateway-file-save'))
    expect((await screen.findByTestId('gateway-file-save-status')).textContent).toBe("Couldn't find your Downloads folder")
  })
})

describe('the viewer in the native shell, where a read of the body cannot be cut short', () => {
  const MB = 1024 * 1024
  const head = (type: string, headers: Record<string, string> = {}) => new Response(null, { status: 200, headers: { 'content-type': type, ...headers } })
  /** HEAD answers `onHead`; any body read answers `onGet`. */
  const gateway = (onHead: () => Response, onGet: (path: string) => Response) => {
    respond = (path, method) => (method === 'HEAD' ? onHead() : onGet(path))
  }
  beforeEach(() => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
  })

  it("does not say the name again when audio or a video cannot be loaded in a tab; the full page does", async () => {
    gateway(() => head('audio/mpeg'), () => new Response('boom', { status: 500 }))
    const tabAudio = render(<GatewayFileView file={file('voice.mp3')} embedded />)
    expect((await screen.findByRole('alert')).textContent).toBe('This file could not be loaded.')
    tabAudio.unmount()
    const pageAudio = render(<GatewayFileView file={file('voice.mp3', 'f2')} />)
    expect((await screen.findByRole('alert')).textContent).toBe('voice.mp3 could not be loaded.')
    pageAudio.unmount()

    gateway(() => head('video/mp4'), (path) => (path.includes('poster') ? served('jpg', 'image/jpeg') : new Response('boom', { status: 500 })))
    const tabVideo = render(<GatewayFileView file={file('clip.mp4', 'f3')} embedded />)
    fireEvent.click(await screen.findByLabelText('Play clip.mp4'))
    expect((await screen.findByTestId('video-player-error')).textContent).toBe("Couldn't load this videoTry again")
    tabVideo.unmount()
    render(<GatewayFileView file={file('clip.mp4', 'f4')} />)
    fireEvent.click(await screen.findByLabelText('Play clip.mp4'))
    expect((await screen.findByTestId('video-player-error')).textContent).toBe("Couldn't load clip.mp4Try again")
  })

  it('opens a picture with a HEAD and then one body read, by its element', async () => {
    gateway(() => head('image/png', { 'content-length': '4' }), () => served('png', 'image/png'))
    render(<GatewayFileView file={file('shot.png')} />)
    const image = (await screen.findByTestId('gateway-file-image')) as HTMLImageElement
    await waitFor(() => expect(image.getAttribute('src')).toBe('blob:test/1'))
    expect(calls).toEqual(['HEAD /api/files/f1', 'GET /api/files/f1'])
  })

  it('opens a video with a HEAD and the poster only, handing the player the gateway address rather than a blob', async () => {
    gateway(() => head('video/mp4', { 'content-length': String(20 * MB) }), (path) => served('jpg', path.includes('poster') ? 'image/jpeg' : 'video/mp4'))
    render(<GatewayFileView file={file('clip.mp4')} />)
    await waitFor(() => expect(screen.getByAltText('clip.mp4 preview').getAttribute('src')).toBe('blob:test/1'))
    expect(calls).toEqual(['HEAD /api/files/f1', 'GET /api/files/f1?poster=1'])
    fireEvent.click(screen.getByLabelText('Play clip.mp4'))
    await screen.findByTestId('video-player-element')
    expect(calls).toEqual(['HEAD /api/files/f1', 'GET /api/files/f1?poster=1', 'GET /api/files/f1?quality=low'])
  })

  it('plays a video through the transport with no credential in the path of the poster, the playback source or the element', async () => {
    gateway(() => head('video/mp4', { 'content-length': String(20 * MB) }), (path) => served('jpg', path.includes('poster') ? 'image/jpeg' : 'video/mp4'))
    const { container } = render(<GatewayFileView file={file('clip.mp4', 'f9')} />)
    await waitFor(() => expect(screen.getByAltText('clip.mp4 preview').getAttribute('src')).toBe('blob:test/1'))
    fireEvent.click(screen.getByLabelText('Play clip.mp4'))
    const element = (await screen.findByTestId('video-player-element')) as HTMLVideoElement
    await waitFor(() => expect(element.getAttribute('src')).toBe('blob:test/1'))
    await waitFor(() => expect(calls).toContain('GET /api/files/f9?quality=low'))
    for (const path of calls) expect(path).not.toMatch(/token|auth|key|secret|bearer|credential/i)
    for (const node of container.querySelectorAll('[src],[href],[poster]')) {
      expect(`${node.getAttribute('src') ?? ''}${node.getAttribute('href') ?? ''}${node.getAttribute('poster') ?? ''}`).not.toMatch(/token|auth|key|secret|bearer|credential/i)
    }
  })

  it('makes a file card of a file past the bridge limit without reading its body', async () => {
    gateway(() => head('application/zip', { 'content-length': String(NATIVE_MAX_RESPONSE_BYTES + 1) }), () => { throw new Error('the body must not be read') })
    render(<GatewayFileView file={file('backup.zip')} />)
    const card = await screen.findByTestId('gateway-file-card')
    expect(card.textContent).toContain('backup.zip')
    expect(card.textContent).toContain('32.0 MB')
    expect(calls).toEqual(['HEAD /api/files/f1'])
  })

  it('makes a file card of text past the bridge limit too, by its HEAD', async () => {
    gateway(() => head('text/plain', { 'content-length': String(NATIVE_MAX_RESPONSE_BYTES + 1) }), () => { throw new Error('the body must not be read') })
    render(<GatewayFileView file={file('huge.log')} />)
    await screen.findByTestId('gateway-file-card')
    expect(calls).toEqual(['HEAD /api/files/f1'])
  })

  it('reads text once after the HEAD, by a range of no more than the limit', async () => {
    gateway(() => head('text/plain', { 'content-length': '5' }), () => served('hello', 'text/plain'))
    render(<GatewayFileView file={file('a.txt')} />)
    expect((await screen.findByTestId('highlighted')).textContent).toBe('hello')
    expect(calls).toEqual(['HEAD /api/files/f1', 'GET /api/files/f1'])
    expect(ranges).toEqual([`bytes=0-${TEXT_LIMIT_BYTES}`])
  })

  it('holds a small file for Save with one GET after the HEAD, where a share sheet can save it', async () => {
    vi.stubGlobal('navigator', { ...navigator, canShare: () => true, share: async () => {} })
    try {
      gateway(() => head('application/zip', { 'content-length': '5' }), () => served('hello', 'application/zip'))
      render(<GatewayFileView file={file('a.zip')} />)
      await screen.findByTestId('gateway-file-card')
      expect(calls).toEqual(['HEAD /api/files/f1', 'GET /api/files/f1'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reads nothing of a file it cannot save: with no share sheet a small archive is one HEAD and a card', async () => {
    gateway(() => head('application/zip', { 'content-length': '193' }), () => { throw new Error('the body must not be read') })
    render(<GatewayFileView file={file('spec.zip')} />)
    const card = await screen.findByTestId('gateway-file-card')
    expect(card.textContent).toContain('spec.zip')
    expect(calls).toEqual(['HEAD /api/files/f1'])
  })

  it('makes a card of a video past the bridge limit: the bridge would refuse its body, so Play could never load it', async () => {
    gateway(() => head('video/webm', { 'content-length': String(NATIVE_MAX_RESPONSE_BYTES + 1) }), () => { throw new Error('the body must not be read') })
    render(<GatewayFileView file={file('huge.webm')} />)
    await screen.findByTestId('gateway-file-card')
    expect(screen.queryByLabelText('Play huge.webm')).toBeNull()
    expect(calls).toEqual(['HEAD /api/files/f1'])
  })

  it('takes the name the gateway served on a HEAD', async () => {
    gateway(() => head('image/png', { 'content-disposition': 'attachment; filename="real.png"' }), () => served('png', 'image/png'))
    render(<GatewayFileView file={file('link text')} />)
    await screen.findByTestId('gateway-file-image')
    expect(screen.getByTestId('gateway-file-name').textContent).toBe('real.png')
  })

  describe('when the HEAD tells nothing usable, the body is never read whole', () => {
    const refused = () => new Response('no', { status: 405 })

    it('a 405 leaves a picture to its element by its name: the one body read is the element\'s own', async () => {
      respond = (_path, method) => (method === 'HEAD' ? refused() : served('png', 'image/png'))
      render(<GatewayFileView file={file('shot.png', 'f7')} />)
      const image = (await screen.findByTestId('gateway-file-image')) as HTMLImageElement
      await waitFor(() => expect(image.getAttribute('src')).toBe('blob:test/1'))
      expect(calls).toEqual(['HEAD /api/files/f7', 'GET /api/files/f7'])
      expect(ranges).toEqual([])
    })

    it('a 405 reads text by a bounded range only', async () => {
      respond = (_path, method) => (method === 'HEAD' ? refused() : served('hello', 'text/plain'))
      render(<GatewayFileView file={file('a.txt', 'f2')} />)
      expect((await screen.findByTestId('highlighted')).textContent).toBe('hello')
      expect(calls).toEqual(['HEAD /api/files/f2', 'GET /api/files/f2'])
      expect(ranges).toEqual([`bytes=0-${TEXT_LIMIT_BYTES}`])
    })

    it('a 405 makes a card of anything else, with no body read', async () => {
      respond = (_path, method) => (method === 'HEAD' ? refused() : (() => { throw new Error('no GET expected') })())
      render(<GatewayFileView file={file('a.zip')} />)
      await screen.findByTestId('gateway-file-card')
      expect(calls).toEqual(['HEAD /api/files/f1'])
    })

    it('a network failure on the HEAD is handled the same way', async () => {
      respond = (_path, method) => { if (method === 'HEAD') throw new Error('offline'); return served('hello', 'text/plain') }
      render(<GatewayFileView file={file('a.txt')} />)
      expect((await screen.findByTestId('highlighted')).textContent).toBe('hello')
      expect(ranges).toEqual([`bytes=0-${TEXT_LIMIT_BYTES}`])
    })

    it('a HEAD with no Content-Length still reads text by range, leaves media to its element and makes a card of the rest', async () => {
      respond = (_path, method) => (method === 'HEAD' ? head('text/plain') : served('hello', 'text/plain'))
      const text = render(<GatewayFileView file={file('a.txt', 'f1')} />)
      expect((await screen.findByTestId('highlighted')).textContent).toBe('hello')
      expect(ranges).toEqual([`bytes=0-${TEXT_LIMIT_BYTES}`])
      text.unmount()
      calls.length = 0
      respond = (path, method) => (method === 'HEAD' ? head('video/mp4') : served('jpg', path.includes('poster') ? 'image/jpeg' : 'video/mp4'))
      const video = render(<GatewayFileView file={file('clip.mp4', 'f2')} />)
      await screen.findByTestId('gateway-file-video')
      await waitFor(() => expect(calls).toEqual(['HEAD /api/files/f2', 'GET /api/files/f2?poster=1']))
      video.unmount()
      calls.length = 0
      respond = (_path, method) => (method === 'HEAD' ? head('application/zip') : (() => { throw new Error('no GET expected') })())
      render(<GatewayFileView file={file('backup.zip', 'f3')} />)
      await screen.findByTestId('gateway-file-card')
      expect(calls).toEqual(['HEAD /api/files/f3'])
    })

    it('a server that ignores the range and sends more than the limit gives a card, not text', async () => {
      respond = (_path, method) => (method === 'HEAD' ? head('text/plain') : served('x'.repeat(TEXT_LIMIT_BYTES + 10), 'text/plain'))
      render(<GatewayFileView file={file('big.log')} />)
      await screen.findByTestId('gateway-file-card')
      expect(screen.queryByTestId('highlighted')).toBeNull()
      expect(ranges).toEqual([`bytes=0-${TEXT_LIMIT_BYTES}`])
    })

    it('a server that honours the range but has more than the limit gives a card sized from Content-Range', async () => {
      respond = (_path, method) => (method === 'HEAD' ? refused() : new Response('x'.repeat(TEXT_LIMIT_BYTES + 1), { status: 206, headers: { 'content-type': 'text/plain', 'content-range': `bytes 0-${TEXT_LIMIT_BYTES}/5000000` } }))
      render(<GatewayFileView file={file('big.log')} />)
      const card = await screen.findByTestId('gateway-file-card')
      expect(card.textContent).toContain('4.8 MB')
    })

    it('an empty file, which a range cannot be satisfied for, is empty text', async () => {
      respond = (_path, method) => (method === 'HEAD' ? head('text/plain', { 'content-length': '0' }) : new Response('', { status: 416 }))
      render(<GatewayFileView file={file('empty.txt')} />)
      expect((await screen.findByTestId('highlighted')).textContent).toBe('')
    })
  })

  it('says a file that is gone no longer exists, once a one-byte read agrees, with no whole body read', async () => {
    respond = () => new Response('no', { status: 404 })
    render(<GatewayFileView file={file('gone.png')} />)
    expect((await screen.findByTestId('gateway-file-error')).textContent).toContain('no longer exists')
    expect(calls).toEqual(['HEAD /api/files/f1', 'GET /api/files/f1'])
    expect(ranges).toEqual(['bytes=0-0'])
  })

  it('does not take a 404 on HEAD as the file being gone: a gateway older than its HEAD route answers that for a file it has', async () => {
    respond = (_path, method) => {
      if (method === 'HEAD') return new Response('no', { status: 404 })
      return served('hello', 'text/plain')
    }
    render(<GatewayFileView file={file('a.txt', 'f5')} />)
    expect((await screen.findByTestId('highlighted')).textContent).toBe('hello')
    expect(ranges).toEqual(['bytes=0-0', `bytes=0-${TEXT_LIMIT_BYTES}`])
  })

  it('in an installed app with no share sheet, drops a file\'s body once its headers are in rather than holding it for a Save', async () => {
    delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    const matchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: query === '(display-mode: standalone)', media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    try {
      let cancelled = false
      respond = () => new Response(new ReadableStream({ cancel() { cancelled = true } }), { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(40 * MB) } })
      const probe = await probeGatewayFile(file('huge.bin'), new AbortController().signal)
      expect(probe).toMatchObject({ status: 'ready', kind: 'file', size: 40 * MB })
      expect((probe as { bytes?: Blob }).bytes).toBeUndefined()
      expect(cancelled).toBe(true)
    } finally {
      window.matchMedia = matchMedia
    }
  })

  it('in a browser never sends a HEAD: it reads the body and drops it for media', async () => {
    delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    respond = () => served('png', 'image/png')
    render(<GatewayFileView file={file('shot.png')} />)
    await screen.findByTestId('gateway-file-image')
    expect(calls).toEqual(['GET /api/files/f1'])
  })
})
