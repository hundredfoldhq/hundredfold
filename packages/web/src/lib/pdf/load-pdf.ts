import type { PDFDocumentProxy, PDFWorker } from "pdfjs-dist"
import { createRangeTransport, openPdfBytes, RANGE_CHUNK_BYTES, type PdfBytes, type PdfSource, type RangeTransportClass } from "@/lib/pdf/range-transport"
import { PdfSourceError } from "@/lib/pdf/pdf-failure"
import { installPdfPolyfills } from "@/lib/pdf/polyfills"

/**
 * Opens a PDF with pdf.js, which is a chunk of its own: nothing here is imported until a PDF is shown, and it is in
 * neither a `vendor-*` chunk nor the service worker's precache. The legacy build is the one used: it carries the
 * polyfills the modern one leaves out for most newer builtins (the iOS 15 web view the native shell targets has few
 * of them), and `polyfills.ts` adds the two it still lacks, in the page and in the worker.
 */
type PdfJs = typeof import("pdfjs-dist")

let library: Promise<PdfJs> | null = null

function loadLibrary(): Promise<PdfJs> {
  installPdfPolyfills()
  library ??= import("pdfjs-dist/legacy/build/pdf.mjs").catch((error: unknown) => {
    // A chunk that failed to load (offline, a deploy replaced it) is tried again on the next open, not remembered.
    library = null
    throw new PdfSourceError("network", error instanceof Error ? error.message : undefined)
  })
  return library
}

let sharedWorker: PDFWorker | null = null
/**
 * When each worker has started. pdf.js's own `worker.promise` resolves as soon as a worker is handed over as a port,
 * whether or not its script ever ran, so it cannot say. A worker that started posts its `ready` message as its script
 * loads; one whose script could not be fetched or run fires `error` instead.
 */
const workerStarts = new WeakMap<PDFWorker, Promise<void>>()
/** Rejects when a worker that started dies: pdf.js leaves a document being loaded on it waiting for ever. */
const workerDeaths = new WeakMap<PDFWorker, Promise<never>>()
const WORKER_STOPPED = "The PDF worker stopped"
/** Ends the loads waiting on a worker, as a network failure that Retry can mend. */
const workerKills = new WeakMap<PDFWorker, (error: Error) => void>()
const workerPorts = new WeakMap<PDFWorker, Worker>()
/** How long a started worker has to answer a ping before it is taken for gone. */
export const WORKER_PING_TIMEOUT_MS = 5_000
let pings = 0
/** How many documents are open (loading, or loaded and not yet destroyed) on each worker. */
const workerUsers = new WeakMap<PDFWorker, number>()
/** Workers a newer one has taken over from, which are ended once the last document on them is. */
const superseded = new WeakSet<PDFWorker>()

/** The one worker every document shares: a module worker of the app's own origin, so the shell's CSP (`worker-src 'self'`) allows it. */
function workerOf(lib: PdfJs): PDFWorker {
  if (!sharedWorker || sharedWorker.destroyed) {
    const port = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" })
    const started = new Promise<void>((resolve, reject) => {
      port.addEventListener("message", () => resolve(), { once: true })
      port.addEventListener("error", (event) => reject(new Error(event.message || "The PDF worker failed to start")), { once: true })
    })
    // Heard by whoever opens a document on this worker; a worker nobody has used yet is not an unhandled rejection.
    started.catch(() => {})
    // The typings declare `port` as null; the library takes the Worker.
    const worker = new lib.PDFWorker({ port: port as unknown as null })
    sharedWorker = worker
    workerStarts.set(worker, started)
    // A worker that dies after it started (out of memory, a script error in it) is no use to the next PDF either: it is
    // dropped as soon as it says so, and the next open starts a new one. The listeners outlive the start, which only the first `error` reaches.
    let die: (error: Error) => void = () => {}
    const died = new Promise<never>((_, reject) => { die = reject })
    died.catch(() => {})
    workerDeaths.set(worker, died)
    workerPorts.set(worker, port)
    workerKills.set(worker, die)
    const gone = () => retireWorker(worker)
    port.addEventListener("error", gone)
  }
  return sharedWorker
}

/** A promise that rejects with an `AbortError` when `signal` aborts, and the way to stop listening once it no longer matters. */
function whenAborted(signal: AbortSignal): { aborted: Promise<never>; stop: () => void } {
  let onAbort = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new DOMException("The PDF was closed before it opened", "AbortError"))
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  })
  aborted.catch(() => {})
  return { aborted, stop: () => signal.removeEventListener("abort", onAbort) }
}

/**
 * Forgets `worker`, so the next document starts a new one: for a worker that failed to start or has died since. A
 * document that fails for its own reasons does not come here: the worker is shared by every open document (the viewer,
 * and any thumbnails drawing beside it), and destroying it would end them all.
 */
function dropWorker(worker: PDFWorker): void {
  worker.destroy()
  // pdf.js ends only a worker it made itself; this one was handed over as a port, so the thread is ended here.
  workerPorts.get(worker)?.terminate()
  if (sharedWorker === worker) sharedWorker = null
}

/**
 * Where pdf.js finds its data files: character maps (CJK text in a font the file does not carry), the standard
 * fonts (the 14 a file may name without embedding) and the image decoders (JPEG 2000, JBIG2).
 * `vite.config.ts` copies them under `assets/pdfjs-<version>/`; the pdf.js version is in the path so a cached copy
 * is never one of another version. They are fetched only when a file needs one, are not precached, and are the
 * app's own files: nothing is ever fetched from another origin.
 */
function dataBase(version: string): string {
  return new URL(`/assets/pdfjs-${version}/`, document.baseURI).href
}

export interface PdfLoad {
  doc: PDFDocumentProxy
  /** Ends the document and everything it holds in the worker. */
  destroy: () => void
}

/**
 * Opens `source`. Canvas only: no script runs (PDF scripting is off by default, and pdf.js 6 compiles nothing with
 * `eval`; its `isEvalSupported` switch is gone), no XFA form,
 * and pdf.js is given bytes and the transport to ask for more, never an address (`useWorkerFetch` and `disableStream`
 * keep it from fetching anything itself, and `disableAutoFetch` keeps it from reading the whole file behind the pages
 * on screen). `onTransportError` hears a range read that failed after the document opened. A document that needs a
 * password fails with a `PasswordException`: there is no password prompt. Rejects with an error `pdfFailureOf` names.
 */
export async function loadPdf(source: PdfSource, signal: AbortSignal, onTransportError: (error: unknown) => void): Promise<PdfLoad> {
  const [lib, bytes] = await Promise.all([loadLibrary(), openPdfBytes(source, signal)])
  // Aborted while the library was still loading: no listener added now would ever fire, so nothing is opened.
  if (signal.aborted) throw new DOMException("The PDF was closed before it opened", "AbortError")
  const { aborted, stop } = whenAborted(signal)
  try {
    return await openDocument(lib, bytes, signal, onTransportError, aborted)
  } finally {
    stop()
  }
}

/** Rejects, as the load itself, with whatever a range read reports while the document opens: pdf.js has no error channel on a range, and would wait for the bytes for ever. */
function transportFailure(onTransportError: (error: unknown) => void): { failed: Promise<never>; report: (error: unknown) => void } {
  let fail: (error: unknown) => void = () => {}
  const failed = new Promise<never>((_, reject) => { fail = reject })
  failed.catch(() => {})
  return { failed, report: (error) => { fail(error); onTransportError(error) } }
}

/**
 * A worker that missed its ping may be dead, or may only be busy: pdf.js decodes on the worker's thread, and a big
 * image can keep it from answering for longer than the ping waits. It is not ended while a document is open on it (a
 * busy worker finishes them; a dead one's are the viewer's to close). New opens go to a new worker, and the old one
 * ends when its last document does.
 */
function supersedeWorker(worker: PDFWorker): void {
  if (sharedWorker === worker) sharedWorker = null
  superseded.add(worker)
  if (!workerUsers.get(worker)) dropWorker(worker)
}

/** One more document is open on `worker`; the returned function says it has ended (once). */
function useWorker(worker: PDFWorker): () => void {
  workerUsers.set(worker, (workerUsers.get(worker) ?? 0) + 1)
  let ended = false
  return () => {
    if (ended) return
    ended = true
    const left = (workerUsers.get(worker) ?? 1) - 1
    workerUsers.set(worker, left)
    if (left === 0 && superseded.has(worker)) dropWorker(worker)
  }
}

/** Drops `worker` and ends every load still waiting on it. */
function retireWorker(worker: PDFWorker): void {
  dropWorker(worker)
  workerKills.get(worker)?.(new Error(WORKER_STOPPED))
}

/**
 * Whether the worker answers a ping (`pdf-worker.ts` replies to it). A worker that closes itself after it started fires
 * no event at all, and pdf.js would wait on it for ever: this is how the next open finds out, before it hands the
 * worker a document.
 */
function answers(port: Worker): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const id = ++pings
    const done = (alive: boolean) => {
      clearTimeout(timer)
      port.removeEventListener("message", onMessage)
      resolve(alive)
    }
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { hundredfoldPong?: number } | null)?.hundredfoldPong === id) done(true)
    }
    const timer = setTimeout(() => done(false), WORKER_PING_TIMEOUT_MS)
    port.addEventListener("message", onMessage)
    try {
      port.postMessage({ hundredfoldPing: id })
    } catch {
      done(false)
    }
  })
}

/** The shared worker once it has started and answers; one that does not is passed over and a new one tried, once. */
async function liveWorker(lib: PdfJs, signal: AbortSignal, aborted: Promise<never>): Promise<PDFWorker> {
  for (let attempt = 0; ; attempt++) {
    const worker = workerOf(lib)
    try {
      await Promise.race([workerStarts.get(worker), aborted])
    } catch (error) {
      if (signal.aborted) throw error
      dropWorker(worker)
      throw new PdfSourceError("network", error instanceof Error ? error.message : undefined)
    }
    if (await Promise.race([answers(workerPorts.get(worker)!), aborted])) return worker
    supersedeWorker(worker)
    if (attempt > 0) throw new PdfSourceError("network", "The PDF worker does not answer")
  }
}

/**
 * Whether a load failed because the worker under it is gone, not because of the file: this module saw it die, pdf.js
 * says so in its own words, or pdf.js destroyed it.
 */
function workerLost(worker: PDFWorker, error: unknown): boolean {
  if (worker.destroyed) return true
  return error instanceof Error && (error.message === WORKER_STOPPED || /\bWorker was (destroyed|terminated)\b/.test(error.message))
}

async function openDocument(lib: PdfJs, bytes: PdfBytes, signal: AbortSignal, onTransportError: (error: unknown) => void, aborted: Promise<never>): Promise<PdfLoad> {
  const worker = await liveWorker(lib, signal, aborted)
  const release = useWorker(worker)
  const { failed, report } = transportFailure(onTransportError)
  const base = dataBase(lib.version)
  const input = bytes.whole
    ? { data: bytes.initial }
    : { range: createRangeTransport(lib.PDFDataRangeTransport as unknown as RangeTransportClass, bytes, signal, report) as InstanceType<typeof lib.PDFDataRangeTransport>, length: bytes.length }
  const task = lib.getDocument({
    ...input,
    worker,
    enableXfa: false,
    disableAutoFetch: true,
    disableStream: true,
    useWorkerFetch: false,
    rangeChunkSize: RANGE_CHUNK_BYTES,
    // A picture bigger than this is skipped rather than decoded: a hostile file could ask for gigabytes.
    maxImageSize: 33_554_432,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
  })
  const destroy = () => {
    void task.destroy().catch(() => {})
    release()
  }
  signal.addEventListener("abort", destroy, { once: true })
  try {
    // The load ends with the document, with the first failure of a range read, or with the abort: whichever comes first.
    const doc = await Promise.race([task.promise, failed, aborted, workerDeaths.get(worker)!])
    // A file with no pages has nothing to show: the viewer would wait for a first page that never comes.
    if (doc.numPages < 1) throw new PdfSourceError("unreadable", "The PDF has no pages")
    return { doc, destroy }
  } catch (error) {
    signal.removeEventListener("abort", destroy)
    destroy()
    // The worker stays when the document is at fault. It goes when the load failed because the worker did: pdf.js says
    // so when it finds the worker destroyed or terminated, and a worker that fired `error` ends the loads waiting on it.
    if (!signal.aborted && workerLost(worker, error)) {
      retireWorker(worker)
      throw new PdfSourceError("network", error instanceof Error ? error.message : undefined)
    }
    throw error
  }
}
