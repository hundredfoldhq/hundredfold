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
  // As in pdf.js 6, a worker handed over as a port is ready at once, whether or not its script ever ran.
  class PDFWorker {
    destroyed = false
    promise = Promise.resolve()
    constructor(readonly options: { port: unknown }) { workers.push(this) }
    get port() { return this.options.port }
    destroy() { this.destroyed = true }
  }
  return { getDocument, destroyTask, PDFDataRangeTransport, PDFWorker, workers, version: '9.9.9' }
})
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => lib)

const opened = vi.hoisted(() => ({ bytes: null as unknown }))
vi.mock('@/lib/pdf/range-transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/range-transport')>()),
  openPdfBytes: async () => opened.bytes,
}))

import { loadPdf } from '@/lib/pdf/load-pdf'
import { PdfSourceError } from '@/lib/pdf/pdf-failure'
import { WORKER_PING_TIMEOUT_MS } from '@/lib/pdf/load-pdf'

/** What the next `Worker` does as its script loads: posts its first message (started), fires `error` (could not start), or does neither (still loading). */
const nextWorker: { start: 'ready' | 'error' | 'silent' } = { start: 'ready' }
class FakeWorker extends EventTarget {
  /** A worker that closed itself after it started: it says nothing, ever, and answers no ping. */
  closed = false
  /** A worker busy with a long decode answers a ping only when it is done: how long, in ms. */
  pongDelay = 0
  terminated = false
  terminate() { this.terminated = true }
  postMessage(message: { hundredfoldPing?: number }) {
    if (this.closed || message.hundredfoldPing === undefined) return
    const pong = () => this.dispatchEvent(Object.assign(new Event('message'), { data: { hundredfoldPong: message.hundredfoldPing } }))
    if (this.pongDelay > 0) setTimeout(pong, this.pongDelay)
    else queueMicrotask(pong)
  }
  constructor(readonly url: URL, readonly options: unknown) {
    super()
    const start = nextWorker.start
    nextWorker.start = 'ready'
    queueMicrotask(() => {
      if (start === 'ready') this.dispatchEvent(new Event('message'))
      else if (start === 'error') this.dispatchEvent(Object.assign(new Event('error'), { message: 'The worker script could not be loaded' }))
    })
  }
}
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
    // The colour profiles are not bundled, and pdf.js does not ask for them while `useWorkerFetch` is off.
    expect(options).not.toHaveProperty('iccUrl')
    for (const key of ['cMapUrl', 'standardFontDataUrl', 'wasmUrl']) {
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
    nextWorker.start = 'error'
    lib.getDocument.mockClear()
    await expect(loadPdf(source, new AbortController().signal, () => {})).rejects.toMatchObject({ name: 'PdfSourceError', kind: 'network' })
    expect(lib.workers).toHaveLength(before + 1)
    expect(lib.workers.at(-1)!.destroyed).toBe(true)
    expect(lib.getDocument).not.toHaveBeenCalled()
    await loadPdf(source, new AbortController().signal, () => {})
    expect(lib.workers).toHaveLength(before + 2)
    expect(lib.getDocument.mock.calls[0][0].worker).toBe(lib.workers.at(-1))
  })

  it('drops a worker that fires error after it started, so the next PDF starts a fresh one and opens', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    const dying = lib.workers.at(-1)!
    const before = lib.workers.length
    ;(dying.port as FakeWorker).dispatchEvent(Object.assign(new Event('error'), { message: 'out of memory' }))
    expect(dying.destroyed).toBe(true)
    // pdf.js does not end a worker it was handed as a port: the thread is ended here.
    expect((dying.port as FakeWorker).terminated).toBe(true)
    lib.getDocument.mockClear()
    const next = await loadPdf(source, new AbortController().signal, () => {})
    expect(next.doc.numPages).toBe(1)
    expect(lib.workers).toHaveLength(before + 1)
    expect(lib.getDocument.mock.calls[0][0].worker).toBe(lib.workers.at(-1))
    expect(lib.getDocument.mock.calls[0][0].worker).not.toBe(dying)
  })

  it('does not take a messageerror for the worker dying: one message that could not be read is not the worker gone', async () => {
    lib.workers.at(-1)!.destroy()
    await loadPdf(source, new AbortController().signal, () => {})
    const shared = lib.workers.at(-1)!
    ;(shared.port as FakeWorker).dispatchEvent(new Event('messageerror'))
    expect(shared.destroyed).toBe(false)
    expect((shared.port as FakeWorker).terminated).toBe(false)
    lib.getDocument.mockClear()
    await loadPdf(source, new AbortController().signal, () => {})
    expect(lib.getDocument.mock.calls[0][0].worker).toBe(shared)
  })

  it('ends a load that is waiting on a worker that dies, as a network failure that Retry can mend, and the next open renders', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    const dying = lib.workers.at(-1)!
    lib.getDocument.mockImplementationOnce(() => ({ promise: new Promise(() => {}), destroy: lib.destroyTask }))
    const load = loadPdf(source, new AbortController().signal, () => {})
    await vi.waitFor(() => expect(lib.getDocument).toHaveBeenCalledTimes(2))
    ;(dying.port as FakeWorker).dispatchEvent(Object.assign(new Event('error'), { message: 'The worker closed' }))
    await expect(load).rejects.toMatchObject({ name: 'PdfSourceError', kind: 'network' })
    expect(lib.destroyTask).toHaveBeenCalled()
    const next = await loadPdf(source, new AbortController().signal, () => {})
    expect(next.doc.numPages).toBe(1)
    expect(lib.workers.at(-1)).not.toBe(dying)
  })

  it('drops the worker when a document fails in the words pdf.js uses for a worker that is gone, and not for any other failure', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    const shared = lib.workers.at(-1)!
    lib.getDocument.mockImplementationOnce(() => ({ promise: Promise.reject(new Error('Unexpected server response (404)')), destroy: lib.destroyTask }))
    await expect(loadPdf(source, new AbortController().signal, () => {})).rejects.toThrow('Unexpected server response')
    expect(shared.destroyed).toBe(false)
    for (const words of ['Worker was terminated.', 'Worker was destroyed']) {
      const current = lib.workers.at(-1)!
      lib.getDocument.mockImplementationOnce(() => ({ promise: Promise.reject(new Error(words)), destroy: lib.destroyTask }))
      await expect(loadPdf(source, new AbortController().signal, () => {})).rejects.toMatchObject({ kind: 'network' })
      expect(current.destroyed).toBe(true)
      await loadPdf(source, new AbortController().signal, () => {})
      expect(lib.workers.at(-1)).not.toBe(current)
    }
  })

  it('finds a worker that closed itself after it started, which fires no event, and opens the next PDF on a new one', async () => {
    // A worker of its own: the ones before it have documents that were never ended.
    lib.workers.at(-1)!.destroy()
    const first = await loadPdf(source, new AbortController().signal, () => {})
    const dead = lib.workers.at(-1)!
    ;(dead.port as FakeWorker).closed = true
    const before = lib.workers.length
    lib.getDocument.mockClear()
    vi.useFakeTimers()
    try {
      const load = loadPdf(source, new AbortController().signal, () => {})
      await vi.advanceTimersByTimeAsync(WORKER_PING_TIMEOUT_MS - 1)
      expect(lib.getDocument).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      const opened = await load
      expect(opened.doc.numPages).toBe(1)
    } finally {
      vi.useRealTimers()
    }
    expect(lib.workers).toHaveLength(before + 1)
    expect(lib.getDocument.mock.calls[0][0].worker).toBe(lib.workers.at(-1))
    // The old worker goes when the document that was open on it does.
    expect(dead.destroyed).toBe(false)
    first.destroy()
    expect(dead.destroyed).toBe(true)
    // The new one answers, so the open after it is not held up.
    lib.getDocument.mockClear()
    await loadPdf(source, new AbortController().signal, () => {})
    expect(lib.getDocument.mock.calls[0][0].worker).toBe(lib.workers.at(-1))
    expect(lib.workers).toHaveLength(before + 1)
  })

  it('does not drop a worker that is only busy: a ping it answers late moves new opens to a new worker, and the document in flight on it still finishes', async () => {
    lib.workers.at(-1)!.destroy()
    // Started and used once, the document since ended: the worker is idle and not due to be dropped.
    ;(await loadPdf(source, new AbortController().signal, () => {})).destroy()
    const busy = lib.workers.at(-1)!
    const before = lib.workers.length
    let finishA: (doc: { numPages: number }) => void = () => {}
    lib.getDocument.mockImplementationOnce(() => ({ promise: new Promise((resolve) => { finishA = resolve }), destroy: lib.destroyTask }))
    lib.getDocument.mockClear()
    vi.useFakeTimers()
    try {
      const loadA = loadPdf(source, new AbortController().signal, () => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(lib.getDocument).toHaveBeenCalledTimes(1)
      expect(lib.getDocument.mock.calls[0][0].worker).toBe(busy)
      // A big image keeps the worker's thread busy past the ping's wait.
      ;(busy.port as FakeWorker).pongDelay = 11_000
      const loadB = loadPdf(source, new AbortController().signal, () => {})
      await vi.advanceTimersByTimeAsync(WORKER_PING_TIMEOUT_MS)
      const openedB = await loadB
      expect(openedB.doc.numPages).toBe(1)
      expect(lib.workers).toHaveLength(before + 1)
      expect(lib.getDocument.mock.calls[1][0].worker).toBe(lib.workers.at(-1))
      // The busy worker is left alone: not destroyed, and its document is not failed.
      expect(busy.destroyed).toBe(false)
      await vi.advanceTimersByTimeAsync(11_000)
      finishA({ numPages: 4 })
      const openedA = await loadA
      expect(openedA.doc.numPages).toBe(4)
      expect(busy.destroyed).toBe(false)
      expect((busy.port as FakeWorker).terminated).toBe(false)
      // Only when nothing is open on it any more.
      openedA.destroy()
      expect(busy.destroyed).toBe(true)
      expect((busy.port as FakeWorker).terminated).toBe(true)
      expect(lib.workers.at(-1)!.destroyed).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends the load of a PDF whose every worker is deaf as a network failure that Retry can mend, rather than waiting for ever', async () => {
    await loadPdf(source, new AbortController().signal, () => {})
    ;(lib.workers.at(-1)!.port as FakeWorker).closed = true
    const deafTo = vi.spyOn(FakeWorker.prototype, 'postMessage').mockImplementation(() => {})
    lib.getDocument.mockClear()
    vi.useFakeTimers()
    try {
      const load = loadPdf(source, new AbortController().signal, () => {})
      load.catch(() => {})
      await vi.advanceTimersByTimeAsync(WORKER_PING_TIMEOUT_MS * 2)
      await expect(load).rejects.toMatchObject({ name: 'PdfSourceError', kind: 'network' })
    } finally {
      vi.useRealTimers()
      deafTo.mockRestore()
    }
    expect(lib.getDocument).not.toHaveBeenCalled()
    expect(lib.workers.at(-1)!.destroyed).toBe(true)
    // Retry: a worker that answers again opens the PDF.
    const retried = await loadPdf(source, new AbortController().signal, () => {})
    expect(retried.doc.numPages).toBe(1)
  })

  it('does not wait for ever on a worker that has neither started nor failed: an abort ends the load', async () => {
    lib.workers.at(-1)!.destroy()
    nextWorker.start = 'silent'
    const controller = new AbortController()
    const load = loadPdf(source, controller.signal, () => {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    await expect(load).rejects.toMatchObject({ name: 'AbortError' })
    expect(lib.getDocument).not.toHaveBeenCalled()
    // The worker is still loading, not failed: it is kept for the next document, not dropped. (This one never will, so the test ends it.)
    expect(lib.workers.at(-1)!.destroyed).toBe(false)
    lib.workers.at(-1)!.destroy()
  })

  it('ends a load that never settles when the signal aborts, and ends the document', async () => {
    lib.getDocument.mockImplementationOnce(() => ({ promise: new Promise(() => {}), destroy: lib.destroyTask }))
    lib.getDocument.mockClear()
    lib.destroyTask.mockClear()
    const controller = new AbortController()
    const load = loadPdf(source, controller.signal, () => {})
    await vi.waitFor(() => expect(lib.getDocument).toHaveBeenCalled())
    controller.abort()
    await expect(load).rejects.toMatchObject({ name: 'AbortError' })
    expect(lib.destroyTask).toHaveBeenCalled()
  })

  it('fails a load that never settles when a range read fails while it opens, and still tells the caller', async () => {
    let transport: { requestDataRange: (begin: number, end: number) => void } | null = null
    opened.bytes = { length: 5_000_000, initial: new Uint8Array(10), whole: false, read: async () => { throw new PdfSourceError('network') } }
    lib.getDocument.mockImplementationOnce((options: Record<string, unknown>) => {
      transport = options.range as typeof transport
      return { promise: new Promise(() => {}), destroy: lib.destroyTask }
    })
    const heard: unknown[] = []
    lib.destroyTask.mockClear()
    const load = loadPdf(source, new AbortController().signal, (error) => heard.push(error))
    await vi.waitFor(() => expect(transport).not.toBeNull())
    transport!.requestDataRange(1_000_000, 1_131_072)
    await expect(load).rejects.toMatchObject({ name: 'PdfSourceError', kind: 'network' })
    expect(heard).toHaveLength(1)
    expect(lib.destroyTask).toHaveBeenCalled()
  })
})
