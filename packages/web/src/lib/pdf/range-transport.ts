import { authFetch } from "@/lib/auth"
import { holdLimit, totalOf, type RangeSupport } from "@/lib/gateway-file-probe"
import { PdfSourceError } from "@/lib/pdf/pdf-failure"

/**
 * How a PDF's bytes reach pdf.js: by `Range` requests through the app's own transport, so a large PDF opens a page at
 * a time and the native shell never pulls a whole file through its 32 MB bridge. The credential travels in the
 * transport's headers, never in a URL: nothing here builds an address with a token in it, and pdf.js is never given a
 * URL to fetch for itself (it is handed bytes, and asks this module for more).
 */

/** What one range read asks for: the first read, and the size pdf.js is told to ask in. */
export const RANGE_CHUNK_BYTES = 128 * 1024

/** A PDF as the probe described it. `size` and `ranges` are what the headers said; null is "not said". */
export interface PdfSource {
  url: string
  size: number | null
  ranges: RangeSupport
}

export interface PdfBytes {
  /** The file's length, when `whole` is false: what pdf.js is told it can ask for. */
  length: number
  /** The first bytes, or all of them when `whole`. */
  initial: Uint8Array
  /** `initial` is the whole file, so nothing more is ever asked for. */
  whole: boolean
  /** Bytes `begin` up to but not including `end`, by a range read; fails with a `PdfSourceError`. */
  read: (begin: number, end: number, signal: AbortSignal) => Promise<Uint8Array>
}

// A refused session can be signed in again and a busy server can answer later; any other refusal is the file's own.
const RETRYABLE_STATUS = (status: number): boolean => status >= 500 || status === 401 || status === 408 || status === 429

function refusal(status: number): PdfSourceError {
  return new PdfSourceError(RETRYABLE_STATUS(status) ? "network" : "unreadable", `The gateway answered ${status}`)
}

async function get(url: string, signal: AbortSignal, range?: string): Promise<Response> {
  try {
    return await authFetch(url, { signal, ...(range ? { headers: { Range: range } } : {}) })
  } catch (error) {
    if (signal.aborted) throw error
    throw new PdfSourceError("network")
  }
}

function declaredLength(res: Response): number | null {
  const header = res.headers.get("content-length")
  const length = header === null ? NaN : Number(header)
  return Number.isFinite(length) ? length : null
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

/** The body of `res`, read only while it stays within `limit`: past it the read stops and the file is too large to open. */
async function readLimited(res: Response, limit: number): Promise<Uint8Array> {
  const declared = declaredLength(res)
  if (declared !== null && declared > limit) {
    void res.body?.cancel().catch(() => {})
    throw new PdfSourceError("too-large")
  }
  if (!res.body) {
    const all = new Uint8Array(await res.arrayBuffer())
    if (all.length > limit) throw new PdfSourceError("too-large")
    return all
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    total += part.value.length
    if (total > limit) {
      void reader.cancel().catch(() => {})
      throw new PdfSourceError("too-large")
    }
    chunks.push(part.value)
  }
  return concat(chunks, total)
}

function startOf(res: Response): number | null {
  const start = /^bytes\s+(\d+)-/i.exec(res.headers.get("content-range") ?? "")
  return start ? Number(start[1]) : null
}

/** One range read. A server that answers a range with the whole file (a 200) still serves it, if the file fits the hold limit. */
async function readRange(url: string, begin: number, end: number, signal: AbortSignal): Promise<Uint8Array> {
  // A read bigger than the hold limit could only be refused after it was made (the file is the same size however it is
  // asked for), and asking again never helps: the request is not made, and the file is too large to open.
  if (end - begin > holdLimit()) throw new PdfSourceError("too-large")
  const res = await get(url, signal, `bytes=${begin}-${end - 1}`)
  if (res.status === 200) return (await readLimited(res, holdLimit())).subarray(begin, end)
  if (res.status !== 206) throw refusal(res.status)
  // Bytes from somewhere else would be taken for the ones asked for, and drawn as a garbled page.
  const start = startOf(res)
  if (start !== null && start !== begin) throw new PdfSourceError("unreadable", "The gateway answered a different range")
  return (await readLimited(res, end - begin)).subarray(0, end - begin)
}

function held(bytes: Uint8Array): PdfBytes {
  return { length: bytes.length, initial: bytes, whole: true, read: async (begin, end) => bytes.subarray(begin, end) }
}

/** The file read in one request (the server has no ranges, or ignored the one asked), and only if it fits the hold limit. */
async function whole(url: string, signal: AbortSignal, answered?: Response): Promise<PdfBytes> {
  const res = answered ?? await get(url, signal)
  if (!res.ok) throw refusal(res.status)
  return held(await readLimited(res, holdLimit()))
}

/**
 * The first bytes of the PDF, and how to read the rest. One range read of `RANGE_CHUNK_BYTES` from the start tells
 * everything: a 206 carries the total in its `Content-Range` (the probe's size is the fallback), a 200 means the range
 * was ignored and the body is the whole file. A whole file is taken only within the hold limit (in the native shell,
 * what its bridge returns); past it, or with no total and no end in sight, the PDF is too large to open here. A server
 * that said it has no ranges is not asked for one.
 */
export async function openPdfBytes(source: PdfSource, signal: AbortSignal): Promise<PdfBytes> {
  const { url, size, ranges } = source
  if (size === 0) throw new PdfSourceError("unreadable", "The file is empty")
  if (ranges === false) {
    if (size !== null && size > holdLimit()) throw new PdfSourceError("too-large")
    return whole(url, signal)
  }
  const first = await get(url, signal, `bytes=0-${RANGE_CHUNK_BYTES - 1}`)
  if (first.status === 200) return whole(url, signal, first)
  if (first.status !== 206) throw refusal(first.status)
  return fromFirstChunk(url, signal, await readLimited(first, RANGE_CHUNK_BYTES * 2), totalOf(first) ?? size)
}

/** What the first chunk says about the file: it is all of it, or `length` long and read on by range, or (no length given) not known to be either. */
function fromFirstChunk(url: string, signal: AbortSignal, initial: Uint8Array, length: number | null): Promise<PdfBytes> | PdfBytes {
  // No total anywhere: a read shorter than the chunk is the whole file; a full chunk may be the first of many.
  if (length === null) return initial.length < RANGE_CHUNK_BYTES ? held(initial) : whole(url, signal)
  if (initial.length >= length) return held(initial.subarray(0, length))
  return { length, initial, whole: false, read: (begin, end, aborted) => readRange(url, begin, end, aborted) }
}

/** The part of pdf.js's `PDFDataRangeTransport` this module relies on, so it can be given the class once the library has loaded. */
export interface RangeTransportLike {
  onDataRange(begin: number, chunk: Uint8Array): void
  requestDataRange(begin: number, end: number): void
  abort(): void
}
export type RangeTransportClass = new (length: number, initialData: Uint8Array | null) => RangeTransportLike

/**
 * A `PDFDataRangeTransport` that answers pdf.js's requests for byte ranges through `bytes.read`. pdf.js has no error
 * channel on a range, so a failed read goes to `onError` (the viewer shows the card); a read finished after `signal`
 * aborted is dropped.
 */
export function createRangeTransport(Base: RangeTransportClass, bytes: PdfBytes, signal: AbortSignal, onError: (error: unknown) => void): RangeTransportLike {
  class AuthRangeTransport extends Base {
    override requestDataRange(begin: number, end: number): void {
      bytes.read(begin, end, signal).then(
        (chunk) => { if (!signal.aborted) this.onDataRange(begin, chunk) },
        (error: unknown) => { if (!signal.aborted) onError(error) },
      )
    }
    override abort(): void {}
  }
  return new AuthRangeTransport(bytes.length, bytes.initial)
}
