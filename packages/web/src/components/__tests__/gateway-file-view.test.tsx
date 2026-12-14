import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GatewayFileView } from '../gateway-file-view'
import { DocView } from '../chat/doc-view'
import { installGatewayTransport, type GatewayTransport } from '@/lib/gateway-transport'

vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'light' }) }))
vi.mock('@/components/markdown-view', () => ({
  MarkdownView: ({ content }: { content: string }) => <div data-testid="rendered-markdown">{content}</div>,
  SyntaxHighlighter: ({ children, language, wrapLongLines }: { children: string; language: string; wrapLongLines?: boolean }) => <pre data-testid="highlighted" data-language={language} data-wrap={String(Boolean(wrapLongLines))}>{children}</pre>,
  oneDark: {},
  oneLight: {},
}))

const requests: string[] = []
let respond: (path: string) => Response
let restore: (() => void) | null = null

function transport(): GatewayTransport {
  return {
    profile: { id: 'browser:http://localhost', origin: 'http://localhost' },
    httpUrl: (path) => `http://localhost${path}`,
    socketUrl: (path) => `ws://localhost${path}`,
    openSocket: () => { throw new Error('unused') },
    request: async (path) => { requests.push(path); return respond(path) },
    navigate: () => {},
  }
}

const served = (body: BlobPart, type: string, headers: Record<string, string> = {}) => new Response(body, { status: 200, headers: { 'content-type': type, ...headers } })
const file = (name: string, id = 'f1') => ({ url: `/api/files/${id}`, name })

beforeEach(() => {
  requests.length = 0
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

/** The picture inside the viewer zooms the way the lightbox it replaced did: pinch, ctrl-wheel, keys, double-click. */
describe('the gateway file viewer zooms a picture', () => {
  async function picture() {
    respond = () => served('png', 'image/png')
    render(<GatewayFileView file={file('shot.png')} embedded />)
    const image = (await screen.findByTestId('gateway-file-image')) as HTMLImageElement
    image.setPointerCapture = () => { throw new DOMException('Synthetic pointer') }
    return image
  }

  it('fits the picture to start with', async () => {
    expect((await picture()).dataset.zoom).toBe('1')
  })

  it('pinches between fit and 4x as two pointers move apart and together', async () => {
    const image = await picture()
    fireEvent.pointerDown(image, { pointerId: 1, clientX: 0, clientY: 0 })
    fireEvent.pointerDown(image, { pointerId: 2, clientX: 100, clientY: 0 })
    fireEvent.pointerMove(image, { pointerId: 2, clientX: 200, clientY: 0 })
    expect(Number(image.dataset.zoom)).toBeGreaterThan(1)
    fireEvent.pointerMove(image, { pointerId: 2, clientX: 1000, clientY: 0 })
    expect(image.dataset.zoom).toBe('4')
    fireEvent.pointerMove(image, { pointerId: 2, clientX: 50, clientY: 0 })
    expect(image.dataset.zoom).toBe('1')
  })

  it('zooms on ctrl-wheel and keeps the browser from zooming the page; a plain wheel still scrolls', async () => {
    const image = await picture()
    const plain = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: 10, clientY: 10 })
    fireEvent(image, plain)
    expect(image.dataset.zoom).toBe('1')
    expect(plain.defaultPrevented).toBe(false)
    const pinch = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120, clientX: 10, clientY: 10 })
    fireEvent(image, pinch)
    expect(Number(image.dataset.zoom)).toBeGreaterThan(1)
    expect(pinch.defaultPrevented).toBe(true)
  })

  it('zooms with + and -, and 0 puts it back, while the viewer has focus', async () => {
    const image = await picture()
    const stage = screen.getByTestId('gateway-file-image-stage')
    stage.focus()
    fireEvent.keyDown(stage, { key: '+' })
    expect(image.dataset.zoom).toBe('1.5')
    fireEvent.keyDown(stage, { key: '=' })
    expect(image.dataset.zoom).toBe('2')
    fireEvent.keyDown(stage, { key: '-' })
    expect(image.dataset.zoom).toBe('1.5')
    fireEvent.keyDown(stage, { key: '0' })
    expect(image.dataset.zoom).toBe('1')
  })

  it('leaves keys typed elsewhere alone: a tab beside a chat must not zoom on the composer\'s "-"', async () => {
    const image = await picture()
    const elsewhere = document.createElement('textarea')
    document.body.append(elsewhere)
    elsewhere.focus()
    fireEvent.keyDown(elsewhere, { key: '+' })
    fireEvent.keyDown(window, { key: '+' })
    expect(image.dataset.zoom).toBe('1')
    elsewhere.remove()
  })

  it('toggles 2x on double-click, and pans by dragging once zoomed', async () => {
    const image = await picture()
    fireEvent.doubleClick(image)
    expect(image.dataset.zoom).toBe('2')
    fireEvent.pointerDown(image, { pointerId: 1, clientX: 20, clientY: 30 })
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 45, clientY: 65 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 45, clientY: 65 })
    expect(image.style.transform).toBe('translate(25px, 35px) scale(2)')
    fireEvent.doubleClick(image)
    expect(image.dataset.zoom).toBe('1')
    expect(image.style.transform).toBe('translate(0px, 0px) scale(1)')
  })

  it('snaps a drag at fit back to centre: there is nothing to pan to', async () => {
    const image = await picture()
    fireEvent.pointerDown(image, { pointerId: 1, clientX: 20, clientY: 30 })
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 120, clientY: 30 })
    fireEvent.pointerUp(image, { pointerId: 1, clientX: 120, clientY: 30 })
    expect(image.style.transform).toBe('translate(0px, 0px) scale(1)')
  })

  it('names the stage a reader focuses to zoom: a labelled group, so its name is read out', async () => {
    const image = await picture()
    const stage = screen.getByRole('group', { name: 'shot.png, zoom with + and -' })
    expect(stage.contains(image)).toBe(true)
  })

  it('offers a zoom control for a reader with no pinch or keyboard', async () => {
    const image = await picture()
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(image.dataset.zoom).toBe('2')
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }))
    expect(image.dataset.zoom).toBe('1')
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

  it('shows text as text with its language, escaped, and HTML as source rather than a page', async () => {
    respond = () => served('<h1>hi</h1><script>window.pwned = 1</script>', 'text/html')
    const { container } = render(<GatewayFileView file={file('page.html')} />)
    const code = await screen.findByTestId('highlighted')
    expect(code.textContent).toBe('<h1>hi</h1><script>window.pwned = 1</script>')
    expect(code.getAttribute('data-language')).toBe('markup')
    expect(screen.getByTestId('gateway-file-text').querySelector('h1')).toBeNull()
    expectNoFramedContent(container)
    expect((window as { pwned?: number }).pwned).toBeUndefined()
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

  it('makes a card of anything else (a PDF, an archive): name, type, size and Save, never a frame', async () => {
    respond = () => served(new Uint8Array(2048), 'application/pdf')
    const { container } = render(<GatewayFileView file={file('spec.pdf')} />)
    const card = await screen.findByTestId('gateway-file-card')
    expect(card.textContent).toContain('spec.pdf')
    expect(card.textContent).toContain('application/pdf')
    expect(card.textContent).toContain('2.0 KB')
    expect(screen.getAllByTestId('gateway-file-save').length).toBeGreaterThan(0)
    expectNoFramedContent(container)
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
