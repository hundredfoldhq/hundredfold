import { useEffect, useState } from "react"
import type { PDFDocumentProxy } from "pdfjs-dist"
import { loadPdf } from "@/lib/pdf/load-pdf"
import { isCancellation, pdfFailureOf, type PdfFailure } from "@/lib/pdf/pdf-failure"
import type { PdfSource } from "@/lib/pdf/range-transport"

export type PdfDocumentState =
  | { status: "loading" }
  | { status: "ready"; doc: PDFDocumentProxy }
  | { status: "failed"; failure: PdfFailure }

/**
 * The document at `source`, loading until it opens. `attempt` re-opens it (the card's Retry). Everything it asked of
 * the network is aborted, and the document is destroyed, when the file changes or the view goes away. `fail` is for
 * the viewer to report a failure the document only showed later (the first page would not draw).
 */
export function usePdfDocument(source: PdfSource, attempt: number): { state: PdfDocumentState; fail: (failure: PdfFailure) => void } {
  const { url, size, ranges } = source
  const key = `${url}\n${attempt}`
  const [held, setHeld] = useState<{ key: string; state: PdfDocumentState } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const settle = (state: PdfDocumentState) => { if (!controller.signal.aborted) setHeld({ key, state }) }
    let destroy: (() => void) | null = null
    loadPdf({ url, size, ranges }, controller.signal, (error) => settle({ status: "failed", failure: pdfFailureOf(error) })).then(
      (loaded) => {
        destroy = loaded.destroy
        settle({ status: "ready", doc: loaded.doc })
      },
      (error: unknown) => { if (!isCancellation(error)) settle({ status: "failed", failure: pdfFailureOf(error) }) },
    )
    return () => {
      controller.abort()
      destroy?.()
    }
  }, [key, url, size, ranges])
  const state: PdfDocumentState = held?.key === key ? held.state : { status: "loading" }
  return { state, fail: (failure) => setHeld({ key, state: { status: "failed", failure } }) }
}
