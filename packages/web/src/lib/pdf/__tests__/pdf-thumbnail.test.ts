import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const loader = vi.hoisted(() => ({ loadPdf: vi.fn() }))
vi.mock('@/lib/pdf/load-pdf', () => ({ loadPdf: loader.loadPdf }))

import { THUMBNAIL_JOB_LIMIT_MS, pdfThumbnail, thumbnailQueueState } from '@/lib/pdf/pdf-thumbnail'

interface Open {
  source: { url: string }
  destroy: ReturnType<typeof vi.fn>
  render: ReturnType<typeof vi.fn>
  finish: () => void
  fail: (error: Error) => void
  onTransportError: (error: unknown) => void
}

const opened: Open[] = []
/** The size each canvas was made at. */
const canvases: { width: number; height: number }[] = []
const made: FakeOffscreen[] = []

class FakeOffscreen {
  constructor(public width: number, public height: number) { canvases.push({ width, height }); made.push(this) }
  convertToBlob = vi.fn(async (options: { type: string }) => new Blob(['x'], { type: options.type }))
}

/** Every `loadPdf` call is a document that opens now and draws when the test says. */
function documentWith(pageWidth = 612, pageHeight = 792, pageNeverArrives = false) {
  loader.loadPdf.mockImplementation(async (source: { url: string }, _signal: AbortSignal, onTransportError: (error: unknown) => void) => {
    let settle: { resolve: () => void; reject: (error: Error) => void } = { resolve: () => {}, reject: () => {} }
    const drawn = new Promise<void>((resolve, reject) => { settle = { resolve, reject } })
    const render = vi.fn(() => ({ promise: drawn, cancel: vi.fn() }))
    const destroy = vi.fn()
    opened.push({ source, destroy, render, finish: settle.resolve, fail: settle.reject, onTransportError })
    const page = { getViewport: ({ scale }: { scale: number }) => ({ width: pageWidth * scale, height: pageHeight * scale }), render }
    return { doc: { numPages: 3, getPage: vi.fn(() => pageNeverArrives ? new Promise(() => {}) : Promise.resolve(page)) }, destroy }
  })
}

const source = (id: string) => ({ url: `/api/work-items/T-1/attachments/${id}`, size: 5_000_000, ranges: null })
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  opened.length = 0
  canvases.length = 0
  made.length = 0
  loader.loadPdf.mockReset()
  vi.stubGlobal('OffscreenCanvas', FakeOffscreen)
  vi.stubGlobal('devicePixelRatio', 3)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:thumb')
  documentWith()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('drawing the first page', () => {
  it('draws page 1 at the card\'s width at the device ratio capped at 2, ends the document, and returns an object URL', async () => {
    const result = pdfThumbnail(source('a'), 208, new AbortController().signal)
    await flush()
    expect(opened).toHaveLength(1)
    expect(opened[0].source).toEqual(source('a'))
    const [{ viewport }] = opened[0].render.mock.calls[0] as unknown as [{ viewport: { width: number } }]
    expect(viewport.width).toBeCloseTo(416, 0)
    // Cropped to the top of the page: no taller than a landscape card is.
    expect(canvases).toEqual([{ width: 416, height: 270 }])
    opened[0].finish()
    await expect(result).resolves.toBe('blob:thumb')
    expect(made[0].width).toBe(0)
    expect(opened[0].destroy).toHaveBeenCalledTimes(1)
  })

  it('keeps the whole of a short page, and crops a tall one to a card\'s height', async () => {
    documentWith(792, 400)
    const wide = pdfThumbnail(source('w'), 200, new AbortController().signal)
    await flush()
    expect(canvases.at(-1)).toEqual({ width: 400, height: 202 })
    opened[0].finish()
    await wide
    documentWith(100, 5000)
    const tall = pdfThumbnail(source('t'), 200, new AbortController().signal)
    await flush()
    expect(canvases.at(-1)).toEqual({ width: 400, height: 260 })
    opened[1].finish()
    await tall
  })

  it('draws on a detached canvas where there is no OffscreenCanvas', async () => {
    vi.unstubAllGlobals()
    vi.stubGlobal('devicePixelRatio', 1)
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(new Blob(['x'], { type: 'image/png' })))
    const result = pdfThumbnail(source('a'), 150, new AbortController().signal)
    await flush()
    const [{ canvas }] = opened[0].render.mock.calls[0] as unknown as [{ canvas: HTMLCanvasElement }]
    expect(canvas).toBeInstanceOf(HTMLCanvasElement)
    expect(canvas.isConnected).toBe(false)
    opened[0].finish()
    await expect(result).resolves.toBe('blob:thumb')
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png')
  })

  it('rejects with the failure when the document does not open or draw, ends the document, and makes no URL', async () => {
    loader.loadPdf.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'PasswordException' }))
    await expect(pdfThumbnail(source('enc'), 208, new AbortController().signal)).rejects.toMatchObject({ name: 'PasswordException' })
    documentWith()
    const result = pdfThumbnail(source('bad'), 208, new AbortController().signal)
    await flush()
    opened[0].fail(new Error('draw failed'))
    await expect(result).rejects.toThrow('draw failed')
    expect(opened[0].destroy).toHaveBeenCalledTimes(1)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('rejects when a range read fails while the page draws, which pdf.js would otherwise wait on for ever', async () => {
    const result = pdfThumbnail(source('net'), 208, new AbortController().signal)
    await flush()
    opened[0].onTransportError(new Error('offline'))
    await expect(result).rejects.toThrow('offline')
    expect(opened[0].destroy).toHaveBeenCalledTimes(1)
  })

  it('makes no URL, and ends the document, when aborted while it draws', async () => {
    const controller = new AbortController()
    const result = pdfThumbnail(source('a'), 208, controller.signal)
    await flush()
    controller.abort()
    opened[0].finish()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(opened[0].destroy).toHaveBeenCalledTimes(1)
  })
})

describe('the queue', () => {
  it('opens one PDF at a time, across callers, in the order asked', async () => {
    const results = ['a', 'b', 'c'].map((id) => pdfThumbnail(source(id), 208, new AbortController().signal))
    await flush()
    expect(opened.map((o) => o.source.url.slice(-1))).toEqual(['a'])
    expect(thumbnailQueueState()).toEqual({ waiting: 2, running: true })
    opened[0].finish()
    await flush()
    expect(opened.map((o) => o.source.url.slice(-1))).toEqual(['a', 'b'])
    opened[1].finish()
    await flush()
    opened[2].finish()
    await Promise.all(results)
    expect(opened).toHaveLength(3)
    expect(thumbnailQueueState()).toEqual({ waiting: 0, running: false })
  })

  it('takes a job aborted while it waits off the queue without opening its file', async () => {
    const first = pdfThumbnail(source('a'), 208, new AbortController().signal)
    const skipped = new AbortController()
    const second = pdfThumbnail(source('b'), 208, skipped.signal)
    const third = pdfThumbnail(source('c'), 208, new AbortController().signal)
    await flush()
    skipped.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    expect(thumbnailQueueState().waiting).toBe(1)
    opened[0].finish()
    await first
    await flush()
    opened[1].finish()
    await third
    expect(opened.map((o) => o.source.url.slice(-1))).toEqual(['a', 'c'])
  })

  it('does not queue a job whose signal has already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(pdfThumbnail(source('a'), 208, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(loader.loadPdf).not.toHaveBeenCalled()
    expect(thumbnailQueueState()).toEqual({ waiting: 0, running: false })
  })

  it('lets a job leave the queue when its page never arrives and it is aborted, and the next file draws', async () => {
    documentWith(612, 792, true)
    const stuck = new AbortController()
    const first = pdfThumbnail(source('a'), 208, stuck.signal)
    await flush()
    documentWith()
    const second = pdfThumbnail(source('b'), 208, new AbortController().signal)
    await flush()
    expect(opened).toHaveLength(1)
    stuck.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await flush()
    expect(opened).toHaveLength(2)
    expect(opened[0].destroy).toHaveBeenCalledTimes(1)
    opened[1].finish()
    await expect(second).resolves.toBe('blob:thumb')
    expect(thumbnailQueueState()).toEqual({ waiting: 0, running: false })
  })

  it('fails a job whose range read fails while the page is being fetched, and the next file draws', async () => {
    documentWith(612, 792, true)
    const first = pdfThumbnail(source('a'), 208, new AbortController().signal)
    await flush()
    documentWith()
    const second = pdfThumbnail(source('b'), 208, new AbortController().signal)
    await flush()
    opened[0].onTransportError(new Error('the tail read failed'))
    await expect(first).rejects.toThrow('the tail read failed')
    await flush()
    expect(opened).toHaveLength(2)
    opened[1].finish()
    await expect(second).resolves.toBe('blob:thumb')
  })

  it('goes on to the next job after one fails or is aborted while it runs', async () => {
    const stopped = new AbortController()
    const first = pdfThumbnail(source('a'), 208, stopped.signal)
    const second = pdfThumbnail(source('b'), 208, new AbortController().signal)
    await flush()
    stopped.abort()
    opened[0].finish()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await flush()
    expect(opened).toHaveLength(2)
    opened[1].fail(new Error('broken'))
    await expect(second).rejects.toThrow('broken')
    const third = pdfThumbnail(source('c'), 208, new AbortController().signal)
    await flush()
    expect(opened).toHaveLength(3)
    opened[2].finish()
    await expect(third).resolves.toBe('blob:thumb')
  })
})

describe('the time limit', () => {
  afterEach(() => vi.useRealTimers())

  it('aborts a job that has run past its limit, fails it as a network failure, and lets the next file draw', async () => {
    vi.useFakeTimers()
    // The document never opens: nothing settles on its own.
    loader.loadPdf.mockImplementationOnce((_source: unknown, signal: AbortSignal) => { opening = signal; return new Promise(() => {}) })
    let opening: AbortSignal | undefined
    const stuck = pdfThumbnail(source('a'), 208, new AbortController().signal)
    stuck.catch(() => {})
    const next = pdfThumbnail(source('b'), 208, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(opening!.aborted).toBe(false)
    expect(thumbnailQueueState()).toEqual({ waiting: 1, running: true })
    await vi.advanceTimersByTimeAsync(THUMBNAIL_JOB_LIMIT_MS - 1)
    expect(thumbnailQueueState()).toEqual({ waiting: 1, running: true })
    await vi.advanceTimersByTimeAsync(1)
    await expect(stuck).rejects.toMatchObject({ kind: 'network' })
    expect(opening!.aborted).toBe(true)
    expect(opened).toHaveLength(1)
    opened[0].finish()
    await expect(next).resolves.toBe('blob:thumb')
    expect(thumbnailQueueState()).toEqual({ waiting: 0, running: false })
  })

  it('counts the limit from the moment the job starts, not from when it was asked for, and not past a finished job', async () => {
    vi.useFakeTimers()
    const first = pdfThumbnail(source('a'), 208, new AbortController().signal)
    const second = pdfThumbnail(source('b'), 208, new AbortController().signal)
    second.catch(() => {})
    await vi.advanceTimersByTimeAsync(THUMBNAIL_JOB_LIMIT_MS - 1_000)
    opened[0].finish()
    await expect(first).resolves.toBe('blob:thumb')
    // The second waited most of a limit and has only now begun.
    await vi.advanceTimersByTimeAsync(THUMBNAIL_JOB_LIMIT_MS - 1_000)
    expect(opened).toHaveLength(2)
    opened[1].finish()
    await expect(second).resolves.toBe('blob:thumb')
  })

  it('makes no picture for a job that finishes drawing after its limit: the page is done only once nobody holds the job', async () => {
    vi.useFakeTimers()
    let release: () => void = () => {}
    let drawn: () => void = () => {}
    loader.loadPdf.mockImplementationOnce(async (_source: unknown, signal: AbortSignal) => {
      await new Promise<void>((resolve) => { release = resolve })
      const render = vi.fn(() => ({ promise: new Promise<void>((resolve) => { drawn = resolve }), cancel() {} }))
      expect(signal.aborted).toBe(true)
      return { doc: { numPages: 1, getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }), render }) }, destroy: vi.fn() }
    })
    const slow = pdfThumbnail(source('a'), 208, new AbortController().signal)
    slow.catch(() => {})
    await vi.advanceTimersByTimeAsync(THUMBNAIL_JOB_LIMIT_MS)
    await expect(slow).rejects.toMatchObject({ kind: 'network' })
    release()
    await vi.advanceTimersByTimeAsync(0)
    drawn()
    await vi.advanceTimersByTimeAsync(0)
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(made.every((canvas) => canvas.width === 0)).toBe(true)
  })
})
