import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RANGE_CHUNK_BYTES, createRangeTransport, openPdfBytes, type PdfBytes, type RangeTransportLike } from '@/lib/pdf/range-transport'
import { holdLimit } from '@/lib/gateway-file-probe'
import { NATIVE_MAX_RESPONSE_BYTES } from '@/platform/native-bridge'

const fetched = vi.hoisted(() => ({ calls: [] as { url: string; range: string | null; signal: AbortSignal | undefined }[], answer: null as null | ((range: string | null) => Response | Promise<Response>) }))
vi.mock('@/lib/auth', () => ({
  authFetch: async (url: string, init: RequestInit = {}) => {
    const range = new Headers(init.headers).get('range')
    fetched.calls.push({ url, range, signal: init.signal ?? undefined })
    if (!fetched.answer) throw new Error('no answer set')
    return fetched.answer(range)
  },
}))

/** A server holding `file`: answers a range with a 206 and the total, or the whole file with a 200 when `ignoreRanges`. */
function server(file: Uint8Array, { ignoreRanges = false, omitTotal = false }: { ignoreRanges?: boolean; omitTotal?: boolean } = {}) {
  fetched.answer = (range) => {
    const match = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null
    if (!match || ignoreRanges) return new Response(body(file), { status: 200, headers: { 'content-length': String(file.length) } })
    const begin = Number(match[1])
    const end = Math.min(Number(match[2]), file.length - 1)
    return new Response(body(file.subarray(begin, end + 1)), { status: 206, headers: { 'content-range': `bytes ${begin}-${end}/${omitTotal ? '*' : file.length}` } })
  }
}

/** Run as the native shell does: its bridge's limit is the hold limit. */
const native = () => { ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {} }
const body = (bytes: Uint8Array) => new Uint8Array(bytes)
const bytesOf = (length: number) => Uint8Array.from({ length }, (_, i) => i % 251)
const source = (size: number | null, ranges: boolean | null = true) => ({ url: '/api/files/p1', size, ranges })
const live = () => new AbortController().signal

beforeEach(() => {
  fetched.calls.length = 0
  fetched.answer = null
})
afterEach(() => {
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
})

describe('opening a PDF by range', () => {
  it('reads the first chunk with a Range header and takes the length from Content-Range, leaving the rest to be asked for', async () => {
    const file = bytesOf(RANGE_CHUNK_BYTES * 4)
    server(file)
    const opened = await openPdfBytes(source(null), live())
    expect(fetched.calls.map((call) => call.range)).toEqual([`bytes=0-${RANGE_CHUNK_BYTES - 1}`])
    expect(opened.whole).toBe(false)
    expect(opened.length).toBe(file.length)
    expect(opened.initial).toEqual(file.subarray(0, RANGE_CHUNK_BYTES))
  })

  it('serves a later range as the bytes asked for, by a 206', async () => {
    const file = bytesOf(RANGE_CHUNK_BYTES * 4)
    server(file)
    const opened = await openPdfBytes(source(file.length), live())
    expect(await opened.read(300_000, 310_000, live())).toEqual(file.subarray(300_000, 310_000))
    expect(fetched.calls[1].range).toBe('bytes=300000-309999')
  })

  it('is the whole file, with nothing more asked for, when it is shorter than a chunk', async () => {
    const file = bytesOf(5_000)
    server(file)
    const opened = await openPdfBytes(source(5_000), live())
    expect(opened.whole).toBe(true)
    expect(opened.initial).toEqual(file)
    expect(fetched.calls).toHaveLength(1)
  })

  it('takes a server that ignores the range (a 200 with the whole body) when the file is within the hold limit', async () => {
    const file = bytesOf(RANGE_CHUNK_BYTES * 3)
    server(file, { ignoreRanges: true })
    const opened = await openPdfBytes(source(file.length), live())
    expect(opened.whole).toBe(true)
    expect(opened.initial).toEqual(file)
  })

  it('refuses a server that ignores the range when the whole file is past the limit, without reading it', async () => {
    native()
    let cancelled = false
    fetched.answer = () => new Response(new ReadableStream({ cancel: () => { cancelled = true } }), { status: 200, headers: { 'content-length': String(NATIVE_MAX_RESPONSE_BYTES + 1) } })
    await expect(openPdfBytes(source(NATIVE_MAX_RESPONSE_BYTES + 1), live())).rejects.toMatchObject({ kind: 'too-large' })
    expect(cancelled).toBe(true)
  })

  it('stops reading a body with no declared length once it passes the limit', async () => {
    native()
    const chunk = new Uint8Array(8 * 1024 * 1024)
    let sent = 0
    fetched.answer = () => new Response(new ReadableStream({ pull(controller) { sent += 1; controller.enqueue(chunk) } }), { status: 200 })
    await expect(openPdfBytes(source(null), live())).rejects.toMatchObject({ kind: 'too-large' })
    expect(sent).toBeLessThan(8)
  })

  it('learns the length from one range read when the probe had none, and falls back to a whole read within the limit when the response gives no total', async () => {
    const file = bytesOf(RANGE_CHUNK_BYTES * 2)
    server(file, { omitTotal: true })
    const opened = await openPdfBytes(source(null), live())
    expect(fetched.calls.map((call) => call.range)).toEqual([`bytes=0-${RANGE_CHUNK_BYTES - 1}`, null])
    expect(opened.whole).toBe(true)
    expect(opened.initial).toEqual(file)
  })

  it('is too large to open when the length is unknown and the whole file will not fit the limit', async () => {
    native()
    fetched.answer = (range) => range
      ? new Response(new Uint8Array(RANGE_CHUNK_BYTES), { status: 206, headers: { 'content-range': `bytes 0-${RANGE_CHUNK_BYTES - 1}/*` } })
      : new Response(new Uint8Array(1), { status: 200, headers: { 'content-length': String(NATIVE_MAX_RESPONSE_BYTES + 5) } })
    await expect(openPdfBytes(source(null), live())).rejects.toMatchObject({ kind: 'too-large' })
  })

  it('does not ask a server that said it has no ranges for one: a file past the limit is too large without a request', async () => {
    native()
    await expect(openPdfBytes(source(NATIVE_MAX_RESPONSE_BYTES + 1, false), live())).rejects.toMatchObject({ kind: 'too-large' })
    expect(fetched.calls).toHaveLength(0)
  })

  it('reads a file within the limit whole when the server has no ranges', async () => {
    const file = bytesOf(10_000)
    server(file)
    const opened = await openPdfBytes(source(10_000, false), live())
    expect(fetched.calls.map((call) => call.range)).toEqual([null])
    expect(opened.initial).toEqual(file)
  })

  it('sends only a Range header: the address carries no credential, query or token', async () => {
    server(bytesOf(RANGE_CHUNK_BYTES * 2))
    const opened = await openPdfBytes(source(null), live())
    await opened.read(RANGE_CHUNK_BYTES, RANGE_CHUNK_BYTES + 10, live())
    for (const call of fetched.calls) expect(call.url).toBe('/api/files/p1')
  })
})

describe('when a read goes wrong', () => {
  it('says the network failed for a refused connection, a server error and an expired session, so Retry is offered', async () => {
    fetched.answer = () => { throw new TypeError('Failed to fetch') }
    await expect(openPdfBytes(source(null), live())).rejects.toMatchObject({ kind: 'network' })
    for (const status of [500, 503, 401]) {
      fetched.answer = () => new Response('', { status })
      await expect(openPdfBytes(source(null), live())).rejects.toMatchObject({ kind: 'network' })
    }
  })

  it('says it could not be read for a file the gateway refuses or does not have, and for an empty one', async () => {
    fetched.answer = () => new Response('', { status: 404 })
    await expect(openPdfBytes(source(null), live())).rejects.toMatchObject({ kind: 'unreadable' })
    await expect(openPdfBytes(source(0), live())).rejects.toMatchObject({ kind: 'unreadable' })
  })

  it('rejects with the abort itself, not a network failure, once the signal has aborted', async () => {
    const controller = new AbortController()
    fetched.answer = async () => { controller.abort(); throw new DOMException('aborted', 'AbortError') }
    await expect(openPdfBytes(source(null), controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('refuses bytes from another place than the ones asked for', async () => {
    const file = bytesOf(RANGE_CHUNK_BYTES * 3)
    server(file)
    const opened = await openPdfBytes(source(file.length), live())
    fetched.answer = () => new Response(new Uint8Array(10), { status: 206, headers: { 'content-range': 'bytes 0-9/999999' } })
    await expect(opened.read(500, 510, live())).rejects.toMatchObject({ kind: 'unreadable' })
  })

  it('serves a range from a whole 200 when the server stopped honouring ranges mid-way, within the limit', async () => {
    const file = bytesOf(RANGE_CHUNK_BYTES * 3)
    server(file)
    const opened = await openPdfBytes(source(file.length), live())
    server(file, { ignoreRanges: true })
    expect(await opened.read(RANGE_CHUNK_BYTES, RANGE_CHUNK_BYTES + 100, live())).toEqual(file.subarray(RANGE_CHUNK_BYTES, RANGE_CHUNK_BYTES + 100))
  })

  it('refuses a later range answered with a whole 200 that is over the hold limit, and stops reading it', async () => {
    native()
    const file = bytesOf(RANGE_CHUNK_BYTES * 3)
    server(file)
    const opened = await openPdfBytes(source(file.length), live())
    let cancelled = false
    fetched.answer = () => new Response(new ReadableStream({ cancel: () => { cancelled = true } }), { status: 200, headers: { 'content-length': String(NATIVE_MAX_RESPONSE_BYTES + 5) } })
    await expect(opened.read(RANGE_CHUNK_BYTES, RANGE_CHUNK_BYTES + 100, live())).rejects.toMatchObject({ kind: 'too-large' })
    expect(cancelled).toBe(true)
  })
})

describe('a read bigger than the hold limit', () => {
  it('is too large to open, and makes no request: a file damaged so that the reader asks for all of it never gets a Retry', async () => {
    const file = bytesOf(RANGE_CHUNK_BYTES * 3)
    server(file)
    const opened = await openPdfBytes(source(file.length), live())
    const asked = fetched.calls.length
    await expect(opened.read(0, holdLimit() + 1, live())).rejects.toMatchObject({ kind: 'too-large' })
    expect(fetched.calls).toHaveLength(asked)
  })

  it('is too large in the native shell once it passes what the bridge returns, and a read at the limit is still made', async () => {
    native()
    const file = bytesOf(RANGE_CHUNK_BYTES * 3)
    server(file)
    const opened = await openPdfBytes(source(file.length), live())
    const asked = fetched.calls.length
    await expect(opened.read(0, NATIVE_MAX_RESPONSE_BYTES + 1, live())).rejects.toMatchObject({ kind: 'too-large' })
    expect(fetched.calls).toHaveLength(asked)
    expect(await opened.read(RANGE_CHUNK_BYTES, RANGE_CHUNK_BYTES + 100, live())).toEqual(file.subarray(RANGE_CHUNK_BYTES, RANGE_CHUNK_BYTES + 100))
    expect(fetched.calls).toHaveLength(asked + 1)
  })
})

describe('the transport handed to pdf.js', () => {
  class FakeBase {
    received: [number, Uint8Array][] = []
    constructor(readonly length: number, readonly initial: Uint8Array | null) {}
    onDataRange(begin: number, chunk: Uint8Array) { this.received.push([begin, chunk]) }
    requestDataRange(_begin: number, _end: number) {}
    abort() {}
  }
  const bytes = (read: PdfBytes['read']): PdfBytes => ({ length: 1000, initial: new Uint8Array(10), whole: false, read })

  it('answers a request for a range with the bytes read, at the offset asked', async () => {
    const transport = createRangeTransport(FakeBase, bytes(async (begin, end) => new Uint8Array(end - begin).fill(7)), live(), () => {}) as RangeTransportLike & FakeBase
    expect(transport.length).toBe(1000)
    transport.requestDataRange(100, 110)
    await vi.waitFor(() => expect(transport.received).toHaveLength(1))
    expect(transport.received[0][0]).toBe(100)
    expect(transport.received[0][1]).toHaveLength(10)
  })

  it('reports a failed read, and drops one that finishes after the view went away', async () => {
    const errors: unknown[] = []
    const controller = new AbortController()
    const failing = createRangeTransport(FakeBase, bytes(async () => { throw new Error('boom') }), controller.signal, (error) => errors.push(error)) as RangeTransportLike & FakeBase
    failing.requestDataRange(0, 10)
    await vi.waitFor(() => expect(errors).toHaveLength(1))

    let finish: (chunk: Uint8Array) => void = () => {}
    const slow = createRangeTransport(FakeBase, bytes(() => new Promise<Uint8Array>((resolve) => { finish = resolve })), controller.signal, (error) => errors.push(error)) as RangeTransportLike & FakeBase
    slow.requestDataRange(0, 10)
    controller.abort()
    finish(new Uint8Array(10))
    await Promise.resolve()
    await Promise.resolve()
    expect(slow.received).toHaveLength(0)
    expect(errors).toHaveLength(1)
  })

  it('aborts the requests it made when the signal aborts: every read is given that signal', async () => {
    const seen: AbortSignal[] = []
    const controller = new AbortController()
    const transport = createRangeTransport(FakeBase, bytes(async (_b, _e, signal) => { seen.push(signal); return new Uint8Array(1) }), controller.signal, () => {})
    transport.requestDataRange(0, 1)
    expect(seen[0]).toBe(controller.signal)
  })
})
