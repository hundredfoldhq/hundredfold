import type { PDFDocumentProxy, PDFWorker } from "pdfjs-dist"
import { createRangeTransport, openPdfBytes, RANGE_CHUNK_BYTES, type PdfSource, type RangeTransportClass } from "@/lib/pdf/range-transport"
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

/** The one worker every document shares: a module worker of the app's own origin, so the shell's CSP (`worker-src 'self'`) allows it. */
function workerOf(lib: PdfJs): PDFWorker {
  if (!sharedWorker || sharedWorker.destroyed) {
    const port = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" })
    // The typings declare `port` as null; the library takes the Worker.
    sharedWorker = new lib.PDFWorker({ port: port as unknown as null })
  }
  return sharedWorker
}

/**
 * Forgets `worker`, so the next document starts a new one: for a worker that failed to start. A document that fails
 * does not come here: the worker is shared by every open document (the viewer, and any thumbnails drawing beside
 * it), and destroying it would end them all.
 */
function dropWorker(worker: PDFWorker): void {
  worker.destroy()
  if (sharedWorker === worker) sharedWorker = null
}

/**
 * Where pdf.js finds its data files: character maps (CJK text in a font the file does not carry), the standard
 * fonts (the 14 a file may name without embedding), the colour profile and the image decoders (JPEG 2000, JBIG2, ICC).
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
  const worker = workerOf(lib)
  try {
    await worker.promise
  } catch (error) {
    dropWorker(worker)
    throw new PdfSourceError("network", error instanceof Error ? error.message : undefined)
  }
  if (signal.aborted) throw new DOMException("The PDF was closed before it opened", "AbortError")
  const base = dataBase(lib.version)
  const input = bytes.whole
    ? { data: bytes.initial }
    : { range: createRangeTransport(lib.PDFDataRangeTransport as unknown as RangeTransportClass, bytes, signal, onTransportError) as InstanceType<typeof lib.PDFDataRangeTransport>, length: bytes.length }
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
    iccUrl: `${base}iccs/`,
    wasmUrl: `${base}wasm/`,
  })
  const destroy = () => { void task.destroy().catch(() => {}) }
  signal.addEventListener("abort", destroy, { once: true })
  try {
    const doc = await task.promise
    // A file with no pages has nothing to show: the viewer would wait for a first page that never comes.
    if (doc.numPages < 1) throw new PdfSourceError("unreadable", "The PDF has no pages")
    return { doc, destroy }
  } catch (error) {
    signal.removeEventListener("abort", destroy)
    destroy()
    // Whatever the failure, the worker stays: it is only dropped, above, when it is the worker that failed.
    throw error
  }
}
