import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const lib = vi.hoisted(() => {
  const destroyTask = vi.fn(async () => {})
  const getDocument = vi.fn((_options: Record<string, unknown>) => ({ promise: Promise.resolve({ numPages: 1 }), destroy: destroyTask }))
  class PDFDataRangeTransport {
    constructor(readonly length: number, readonly initial: Uint8Array | null) {}
    onDataRange() {}
    requestDataRange() {}
    abort() {}
  }
  const workers: PDFWorker[] = []
  const nextWorkerStart: { failure: Error | null } = { failure: null }
  class PDFWorker {
    destroyed = false
    promise: Promise<void>
    constructor(readonly options: { port: unknown }) {
      const failure = nextWorkerStart.failure
      nextWorkerStart.failure = null
      this.promise = failure ? Promise.reject(failure) : Promise.resolve()
      this.promise.catch(() => {})
      workers.push(this)
    }
    get port() { return this.options.port }
    destroy() { this.destroyed = true }
  }
  return { getDocument, destroyTask, PDFDataRangeTransport, PDFWorker, workers, nextWorkerStart, version: '9.9.9' }
})
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => lib)

const opened = vi.hoisted(() => ({ bytes: null as unknown }))
vi.mock('@/lib/pdf/range-transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/range-transport')>()),
  openPdfBytes: async () => opened.bytes,
}))

import { loadPdf } from '@/lib/pdf/load-pdf'

class FakeWorker { constructor(readonly url: URL, readonly options: unknown) {} }
const ranged = () => ({ length: 5_000_000, initial: new Uint8Array(10), whole: false, read: async () => new Uint8Array(1) })
const source = { url: '/api/files/p1', size: 5_000_000, ranges: true as const }

beforeEach(() => {
  vi.stubGlobal('Worker', FakeWorker)
  lib.getDocument.mockClear()
  lib.destroyTask.mockClear()
  opened.bytes = ranged()
})
afterEach(() => vi.unstubAllGlobals())

describe('opening a document with pdf.js', () => {
  it('turns off everything that could run or fetch: no streaming, no auto-fetch, no worker fetch, no XFA', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    const options = lib.getDocument.mock.calls[0][0]
    expect(options).toMatchObject({ disableStream: true, disableAutoFetch: true, useWorkerFetch: false, enableXfa: false })
    expect(options.url).toBeUndefined()
    expect(options.httpHeaders).toBeUndefined()
    expect(options.withCredentials).toBeUndefined()
  })

  it('reads by range through the transport it is given, never by an address', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    const options = lib.getDocument.mock.calls[0][0]
    expect(options.range).toBeInstanceOf(lib.PDFDataRangeTransport)
    expect(options.length).toBe(5_000_000)
    expect(options.data).toBeUndefined()
  })

  it('is handed the bytes when the file was read whole', async () => {
    const whole = new Uint8Array([1, 2, 3])
    opened.bytes = { length: 3, initial: whole, whole: true, read: async () => whole }
    await loadPdf(source, new AbortController().signal, () => {})
    const options = lib.getDocument.mock.calls[0][0]
    expect(options.data).toBe(whole)
    expect(options.range).toBeUndefined()
  })

  it('finds its data files on the app\'s own origin, under a path with the library version, and nowhere else', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    const options = lib.getDocument.mock.calls[0][0] as Record<string, string>
    for (const key of ['cMapUrl', 'standardFontDataUrl', 'iccUrl', 'wasmUrl']) {
      const url = new URL(options[key])
      expect(url.origin).toBe(window.location.origin)
      expect(url.pathname).toMatch(/^\/assets\/pdfjs-9\.9\.9\/[a-z_]+\/$/)
      expect(url.search).toBe('')
    }
  })

  it('shares one worker between documents, a module worker of the app\'s own', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    await loadPdf(source, new AbortController().signal, () => {})
    const [first, second] = lib.getDocument.mock.calls.map((call) => call[0].worker)
    expect(second).toBe(first)
    expect(lib.workers).toHaveLength(1)
    expect((lib.workers[0].port as FakeWorker).options).toEqual({ type: 'module' })
  })

  it('ends the document when the signal aborts', async () => {
    const controller = new AbortController()
    await loadPdf(source, controller.signal, () => {})
    expect(lib.destroyTask).not.toHaveBeenCalled()
    controller.abort()
    expect(lib.destroyTask).toHaveBeenCalledTimes(1)
  })

  it('opens nothing, and holds nothing, when the signal aborted while the library was loading', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(loadPdf(source, controller.signal, () => {})).rejects.toMatchObject({ name: 'AbortError' })
    expect(lib.getDocument).not.toHaveBeenCalled()
  })

  it('refuses a document with no pages as unreadable, ends it, and keeps the worker', async () => {
    lib.getDocument.mockImplementationOnce(() => ({ promise: Promise.resolve({ numPages: 0 }), destroy: lib.destroyTask }))
    await expect(loadPdf(source, new AbortController().signal, () => {})).rejects.toMatchObject({ kind: 'unreadable' })
    expect(lib.destroyTask).toHaveBeenCalledTimes(1)
    const kept = lib.workers.length
    await loadPdf(source, new AbortController().signal, () => {})
    expect(lib.workers.length).toBe(kept)
  })

  it('keeps the worker, and every document open on it, when a document fails', async () => {
    const failure = (name: string) => Object.assign(new Error(name), { name })
    const openTask = vi.fn(async () => {})
    lib.getDocument.mockImplementationOnce(() => ({ promise: Promise.resolve({ numPages: 3 }), destroy: openTask }))
    const open = await loadPdf(source, new AbortController().signal, () => {})
    const shared = lib.workers.at(-1)!
    const started = lib.workers.length
    for (const name of ['PasswordException', 'InvalidPDFException', 'UnexpectedResponseException', 'MissingPDFException', 'Error']) {
      lib.getDocument.mockImplementationOnce(() => ({ promise: Promise.reject(failure(name)), destroy: lib.destroyTask }))
      await expect(loadPdf(source, new AbortController().signal, () => {})).rejects.toMatchObject({ name })
    }
    expect(shared.destroyed).toBe(false)
    expect(openTask).not.toHaveBeenCalled()
    expect(open.doc.numPages).toBe(3)
    await loadPdf(source, new AbortController().signal, () => {})
    expect(lib.workers).toHaveLength(started)
  })

  it('drops the worker, and says it is the network, only when the worker itself failed to start', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    lib.workers.at(-1)!.destroy()
    const before = lib.workers.length
    lib.nextWorkerStart.failure = new Error('The worker could not start')
    lib.getDocument.mockClear()
    await expect(loadPdf(source, new AbortController().signal, () => {})).rejects.toMatchObject({ name: 'PdfSourceError', kind: 'network' })
    expect(lib.workers).toHaveLength(before + 1)
    expect(lib.workers.at(-1)!.destroyed).toBe(true)
    expect(lib.getDocument).not.toHaveBeenCalled()
    await loadPdf(source, new AbortController().signal, () => {})
    expect(lib.workers).toHaveLength(before + 2)
    expect(lib.getDocument.mock.calls[0][0].worker).toBe(lib.workers.at(-1))
  })
})
