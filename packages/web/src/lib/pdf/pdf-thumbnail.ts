import type { PDFPageProxy } from "pdfjs-dist"
import { loadPdf } from "@/lib/pdf/load-pdf"
import { MAX_DEVICE_PIXEL_RATIO, MAX_CANVAS_PIXELS } from "@/lib/pdf/page-geometry"
import { PdfSourceError } from "@/lib/pdf/pdf-failure"
import type { PdfSource } from "@/lib/pdf/range-transport"

/**
 * The first page of a PDF as a picture, for the Files tab's preview tile. It opens the file with `loadPdf` (the same
 * ranged transport as the viewer: a large PDF is never read whole), draws page 1, keeps the picture as an object URL and
 * ends the document at once, so a strip of tiles holds pictures and not open documents. One PDF is open at a time across
 * the app: the worker and the gateway have better things to do than parse a dozen files at once on a phone.
 */

const abortError = (): DOMException => new DOMException("The thumbnail was cancelled", "AbortError")

/** A thumbnail is the top of the page and no more than this many times as tall as it is wide: a card shows a landscape box's worth of it. */
const MAX_HEIGHT_OVER_WIDTH = 0.65

/** How long a thumbnail may take from the moment it starts: a slow gateway must not hold the one place in the queue for the rest of the session. */
export const THUMBNAIL_JOB_LIMIT_MS = 20_000

interface Job {
  run: (signal: AbortSignal) => Promise<string>
  /** The caller's: its abort stops the job whether it waits or runs. */
  signal: AbortSignal
  resolve: (url: string) => void
  reject: (error: unknown) => void
  /** Stops listening for the abort that would take the job off the queue. */
  leave: () => void
}

const waiting: Job[] = []
let running = false

/**
 * Runs `job` under its time limit. Past the limit the job is aborted and fails as a network failure (a transient one:
 * the file is not known to be at fault), and the queue moves on at once, without waiting for the aborted work to
 * unwind. A picture the aborted work still finishes is revoked, as nobody is left to hold it.
 */
function runJob(job: Job, done: () => void): void {
  const own = new AbortController()
  const stop = () => own.abort()
  job.signal.addEventListener("abort", stop, { once: true })
  let ended = false
  const end = (settle: () => void) => {
    if (ended) return
    ended = true
    clearTimeout(timer)
    job.signal.removeEventListener("abort", stop)
    settle()
    done()
  }
  const timer = setTimeout(() => {
    own.abort()
    end(() => job.reject(new PdfSourceError("network", "The thumbnail took too long")))
  }, THUMBNAIL_JOB_LIMIT_MS)
  job.run(own.signal).then(
    (url) => {
      if (ended) URL.revokeObjectURL(url)
      else end(() => job.resolve(url))
    },
    (error: unknown) => end(() => job.reject(error)),
  )
}

function pump(): void {
  if (running) return
  const job = waiting.shift()
  if (!job) return
  job.leave()
  running = true
  runJob(job, () => {
    running = false
    pump()
  })
}

function enqueue(signal: AbortSignal, run: (signal: AbortSignal) => Promise<string>): Promise<string> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<string>((resolve, reject) => {
    const job: Job = {
      run,
      signal,
      resolve,
      reject,
      leave: () => signal.removeEventListener("abort", onAbort),
    }
    // Aborted while it waits: it leaves the queue without ever opening a file.
    function onAbort(): void {
      const at = waiting.indexOf(job)
      if (at >= 0) waiting.splice(at, 1)
      reject(abortError())
    }
    signal.addEventListener("abort", onAbort, { once: true })
    waiting.push(job)
    pump()
  })
}

/** What the queue holds, and whether a PDF is open now: for tests. */
export function thumbnailQueueState(): { waiting: number; running: boolean } {
  return { waiting: waiting.length, running }
}

type Drawn = OffscreenCanvas | HTMLCanvasElement

function makeCanvas(width: number, height: number): Drawn {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height)
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  return canvas
}

function toBlob(canvas: Drawn): Promise<Blob> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type: "image/png" })
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("The canvas gave no picture")), "image/png"))
}

function release(canvas: Drawn): void {
  // Zero size is what frees the pixels; dropping the reference alone leaves it to the collector.
  canvas.width = 0
  canvas.height = 0
}

/**
 * Ends with the first of: a range read failing (pdf.js has no error channel on one, and would wait for the bytes for
 * ever) or the abort. Everything `draw` awaits is raced against it, so a job always leaves the queue: a job that never
 * settled would hold the one place in it for the rest of the session.
 */
function bailOut(signal: AbortSignal): { bail: Promise<never>; onTransportError: (error: unknown) => void } {
  let fail: (error: unknown) => void = () => {}
  const bail = new Promise<never>((_, reject) => { fail = reject })
  // Heard only when something is raced against it and it settles first.
  bail.catch(() => {})
  if (signal.aborted) fail(abortError())
  else signal.addEventListener("abort", () => fail(abortError()), { once: true })
  return { bail, onTransportError: fail }
}

/** Page 1 drawn into a new canvas `cssWidth` wide (the top of it: no taller than `MAX_HEIGHT_OVER_WIDTH` times its width), and the PNG of it as an object URL. */
async function drawPage(page: PDFPageProxy, cssWidth: number, signal: AbortSignal, bail: Promise<never>): Promise<string> {
  const natural = page.getViewport({ scale: 1 })
  const wanted = Math.max(1, Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO))
  const kept = Math.min((cssWidth * natural.height) / natural.width, cssWidth * MAX_HEIGHT_OVER_WIDTH)
  const ratio = Math.min(wanted, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssWidth * kept)))
  const viewport = page.getViewport({ scale: (cssWidth / natural.width) * ratio })
  const canvas = makeCanvas(Math.max(1, Math.floor(viewport.width)), Math.max(1, Math.floor(kept * ratio)))
  const task = page.render({ canvas: canvas as HTMLCanvasElement, viewport })
  try {
    await Promise.race([task.promise, bail])
    if (signal.aborted) throw abortError()
    const blob = await toBlob(canvas)
    // Aborted while the picture was being made: no URL is made, so none is left to revoke.
    if (signal.aborted) throw abortError()
    return URL.createObjectURL(blob)
  } finally {
    // After a bail-out the render may still be running: stop it so it does not go on holding the canvas.
    task.cancel()
    release(canvas)
  }
}

async function draw(source: PdfSource, cssWidth: number, signal: AbortSignal): Promise<string> {
  const { bail, onTransportError } = bailOut(signal)
  const loaded = await loadPdf(source, signal, onTransportError)
  try {
    const page = await Promise.race([loaded.doc.getPage(1), bail])
    if (signal.aborted) throw abortError()
    return await drawPage(page, cssWidth, signal, bail)
  } finally {
    loaded.destroy()
  }
}

/**
 * Page 1 of `source` drawn `cssWidth` CSS pixels wide (at the device's pixel ratio, at most 2), as an object URL the
 * caller owns and must revoke (the cache does). Waits its turn behind other thumbnails; an abort while it waits
 * removes it without opening anything. Rejects with a `PdfSourceError` or a pdf.js exception `pdfFailureOf` names, or an
 * `AbortError`.
 */
export function pdfThumbnail(source: PdfSource, cssWidth: number, signal: AbortSignal): Promise<string> {
  return enqueue(signal, (limited) => draw(source, cssWidth, limited))
}
