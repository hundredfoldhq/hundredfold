import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GatewayFileView } from '@/components/gateway-file-view'
import { installGatewayTransport, type GatewayTransport } from '@/lib/gateway-transport'
import { NATIVE_MAX_RESPONSE_BYTES } from '@/platform/native-bridge'
import { probeGatewayFile } from '@/lib/gateway-file-probe'
import { PdfSourceError } from '@/lib/pdf/pdf-failure'
import { fakeDoc, sizeScroller } from './fake-pdf'

vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'light' }) }))
const loader = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('@/lib/pdf/load-pdf', () => ({ loadPdf: loader.load }))

const calls: string[] = []
const ranges: string[] = []
let respond: (method: string) => Response
let restore: (() => void) | null = null
let unsize: () => void

function transport(): GatewayTransport {
  return {
    profile: { id: 'browser:http://localhost', origin: 'http://localhost' },
    httpUrl: (path) => `http://localhost${path}`,
    socketUrl: (path) => `ws://localhost${path}`,
    openSocket: () => { throw new Error('unused') },
    request: async (path, init) => {
      const range = new Headers(init?.headers).get('range')
      if (range) ranges.push(range)
      calls.push(`${init?.method ?? 'GET'} ${path}`)
      return respond(init?.method ?? 'GET')
    },
    navigate: () => {},
  }
}

const pdfHeaders = (extra: Record<string, string> = {}) => ({ 'content-type': 'application/pdf', 'accept-ranges': 'bytes', 'content-length': '5000000', ...extra })
const file = (name = 'spec.pdf', id = 'p1') => ({ url: `/api/files/${id}`, name })
const named = (name: string) => Object.assign(new Error(name), { name })
const ready = () => loader.load.mockImplementation(async () => ({ doc: fakeDoc(4).doc, destroy: vi.fn() }))

beforeEach(() => {
  calls.length = 0
  ranges.length = 0
  loader.load.mockReset()
  restore = installGatewayTransport(transport())
  unsize = sizeScroller(800, 700)
  respond = () => new Response(null, { status: 200, headers: pdfHeaders() })
})
afterEach(() => {
  restore?.()
  unsize()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
})

describe('the probe of a PDF', () => {
  it('settles from the headers in a browser: the body read is cancelled once they are in, and the size and range support are carried', async () => {
    let cancelled = false
    respond = () => new Response(new ReadableStream({ cancel: () => { cancelled = true } }), { status: 200, headers: pdfHeaders({ 'content-length': '123456' }) })
    const probe = await probeGatewayFile(file(), new AbortController().signal)
    expect(probe).toEqual({ status: 'ready', kind: 'pdf', mime: 'application/pdf', size: 123456, ranges: true })
    expect(cancelled).toBe(true)
    expect(calls).toEqual(['GET /api/files/p1'])
  })

  it('says so as data when the size is unknown or the server has no ranges', async () => {
    respond = () => new Response(null, { status: 200, headers: { 'content-type': 'application/pdf', 'accept-ranges': 'none' } })
    expect(await probeGatewayFile(file(), new AbortController().signal)).toMatchObject({ kind: 'pdf', size: null, ranges: false })
    respond = () => new Response(null, { status: 200, headers: { 'content-type': 'application/pdf', 'content-length': '10' } })
    expect(await probeGatewayFile(file(), new AbortController().signal)).toMatchObject({ kind: 'pdf', size: 10, ranges: null })
  })

  it('goes by the name when the type says nothing, and by the type when it says something else', async () => {
    respond = () => new Response(null, { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': '10' } })
    expect((await probeGatewayFile(file('report.pdf'), new AbortController().signal))).toMatchObject({ kind: 'pdf' })
    respond = () => new Response('png', { status: 200, headers: { 'content-type': 'image/png' } })
    expect((await probeGatewayFile(file('scan.pdf'), new AbortController().signal))).toMatchObject({ kind: 'image' })
  })

  it('in the native shell is a HEAD alone: no body is read, and a PDF past the bridge limit is still a PDF', async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    respond = (method) => {
      if (method !== 'HEAD') throw new Error('no body read expected')
      return new Response(null, { status: 200, headers: pdfHeaders({ 'content-length': String(NATIVE_MAX_RESPONSE_BYTES * 3) }) })
    }
    const probe = await probeGatewayFile(file(), new AbortController().signal)
    expect(probe).toMatchObject({ status: 'ready', kind: 'pdf', size: NATIVE_MAX_RESPONSE_BYTES * 3, ranges: true })
    expect(calls).toEqual(['HEAD /api/files/p1'])
  })

  it('in the native shell goes by the name when the HEAD tells nothing, with no size', async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    respond = () => new Response('no', { status: 405 })
    expect(await probeGatewayFile(file('a.pdf'), new AbortController().signal)).toMatchObject({ kind: 'pdf', size: null, ranges: null })
    expect(calls).toEqual(['HEAD /api/files/p1'])
  })
})

describe('the viewer opens a PDF', () => {
  it('hands the renderer the address, size and range support, and draws it with nothing framed and no address carrying a token', async () => {
    ready()
    const { container } = render(<GatewayFileView file={file()} embedded />)
    await waitFor(() => expect(screen.getByTestId('gateway-file-pdf-viewer')).toBeTruthy())
    expect(loader.load).toHaveBeenCalledWith({ url: '/api/files/p1', size: 5000000, ranges: true }, expect.any(AbortSignal), expect.any(Function))
    await waitFor(() => expect(screen.queryByTestId('gateway-file-pdf-loading')).toBeNull())
    for (const tag of ['iframe', 'object', 'embed', 'script', 'frame', 'a']) expect(container.querySelector(tag), tag).toBeNull()
    expect(container.innerHTML).not.toMatch(/blob:|token=|access_token|[?&]key=/)
    expect(calls.every((call) => call.endsWith('/api/files/p1'))).toBe(true)
  })

  it('says it is loading until the first page has drawn', async () => {
    let finish: (value: unknown) => void = () => {}
    loader.load.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    render(<GatewayFileView file={file()} embedded />)
    expect((await screen.findByTestId('gateway-file-pdf-loading')).textContent).toContain('Loading PDF…')
    finish({ doc: fakeDoc(2).doc, destroy: vi.fn() })
    await waitFor(() => expect(screen.queryByTestId('gateway-file-pdf-loading')).toBeNull())
  })

  it('offers Save in the header as for other kinds, and never holds the bytes for it', async () => {
    vi.stubGlobal('navigator', { ...navigator, canShare: () => true, share: async () => {} })
    ready()
    render(<GatewayFileView file={file()} embedded />)
    await screen.findByTestId('gateway-file-pdf-viewer')
    expect(screen.getByTestId('gateway-file-save')).toBeTruthy()
    expect(calls).toEqual(['GET /api/files/p1'])
  })

  it('is drawn in the desktop shell too, not a card: a HEAD is all the viewer reads itself, and Save goes to Downloads', async () => {
    const saveToDownloads = vi.fn(async () => ({ fileName: 'spec.pdf', directory: '/home/u/Downloads' }))
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'macos', saveToDownloads }
    ready()
    render(<GatewayFileView file={file()} embedded />)
    await screen.findByTestId('gateway-file-pdf-viewer')
    expect(screen.queryByTestId('gateway-file-card')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save spec.pdf to Downloads' }))
    expect((await screen.findByTestId('gateway-file-save-status')).textContent).toBe('Saved spec.pdf to Downloads')
    expect(saveToDownloads).toHaveBeenCalledWith({ target: { origin: 'http://localhost' }, path: '/api/files/p1', fileName: 'spec.pdf' })
    expect(calls).toEqual(['HEAD /api/files/p1'])
  })

  it('destroys the document and aborts what it asked of the network when the view goes away', async () => {
    const destroy = vi.fn()
    let signal: AbortSignal | null = null
    loader.load.mockImplementation(async (_source: unknown, aborts: AbortSignal) => { signal = aborts; return { doc: fakeDoc(2).doc, destroy } })
    const view = render(<GatewayFileView file={file()} embedded />)
    await screen.findByTestId('gateway-file-pdf-viewer')
    view.unmount()
    expect(signal!.aborted).toBe(true)
    expect(destroy).toHaveBeenCalled()
  })
})

describe('a PDF that cannot be shown is a file card with the reason, and Save still works', () => {
  async function failsWith(error: unknown) {
    loader.load.mockRejectedValue(error)
    vi.stubGlobal('navigator', { ...navigator, canShare: () => true, share: async () => {} })
    render(<GatewayFileView file={file()} embedded />)
    const reason = await screen.findByTestId('gateway-file-card-reason')
    expect(screen.getByTestId('gateway-file-card')).toBeTruthy()
    expect(screen.getAllByTestId('gateway-file-save').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('gateway-file-pdf-viewer')).toBeNull()
    return reason.textContent
  }

  it('says it is password-protected, with no prompt for a password', async () => {
    expect(await failsWith(named('PasswordException'))).toBe('This PDF is password-protected.')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByTestId('gateway-file-retry')).toBeNull()
  })

  it("says it couldn't be read for a file that is not a PDF or is broken", async () => {
    expect(await failsWith(named('InvalidPDFException'))).toBe("This PDF couldn't be read.")
    expect(screen.queryByTestId('gateway-file-retry')).toBeNull()
  })

  it("says it couldn't be read for a PDF with no pages, rather than loading for ever", async () => {
    expect(await failsWith(new PdfSourceError('unreadable'))).toBe("This PDF couldn't be read.")
    expect(screen.queryByTestId('gateway-file-pdf-loading')).toBeNull()
  })

  it('says it is too large to open when it cannot be read whole and has no ranges', async () => {
    expect(await failsWith(new PdfSourceError('too-large'))).toBe('This PDF is too large to open here.')
    expect(screen.queryByTestId('gateway-file-retry')).toBeNull()
  })

  it('offers Retry for a network failure, and opens the PDF when the retry works', async () => {
    expect(await failsWith(new PdfSourceError('network'))).toBe("Couldn't load this PDF.")
    ready()
    fireEvent.click(screen.getByTestId('gateway-file-retry'))
    await screen.findByTestId('gateway-file-pdf-viewer')
    expect(loader.load).toHaveBeenCalledTimes(2)
  })

  it('shows a card for a first page that will not draw, once the document has opened', async () => {
    const fake = fakeDoc(3, undefined, { firstPageError: named('InvalidPDFException') })
    loader.load.mockResolvedValue({ doc: fake.doc, destroy: vi.fn() })
    render(<GatewayFileView file={file()} embedded />)
    expect((await screen.findByTestId('gateway-file-card-reason')).textContent).toBe("This PDF couldn't be read.")
  })

  it('shows a card when a range read fails after the document opened', async () => {
    let report: (error: unknown) => void = () => {}
    loader.load.mockImplementation(async (_source: unknown, _signal: unknown, onError: (error: unknown) => void) => { report = onError; return { doc: fakeDoc(3, undefined, { hang: true }).doc, destroy: vi.fn() } })
    render(<GatewayFileView file={file()} embedded />)
    await screen.findByTestId('gateway-file-pdf-viewer')
    report(new PdfSourceError('network'))
    expect((await screen.findByTestId('gateway-file-card-reason')).textContent).toBe("Couldn't load this PDF.")
    expect(screen.getByTestId('gateway-file-retry')).toBeTruthy()
  })
})
