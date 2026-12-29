import { memo, useEffect, useRef, useState } from "react"
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist"
import { isCancellation } from "@/lib/pdf/pdf-failure"
import { drawPage, pageAspect, releaseCanvas, type PageDraw } from "@/lib/pdf/render-page"

export interface PdfPageProps {
  doc: PDFDocumentProxy
  /** 0-based. */
  index: number
  total: number
  /** The box's size in CSS pixels, which follows the zoom at once. */
  width: number
  height: number
  top: number
  left: number
  /** The width the canvas is drawn at: the zoom's, once it has settled. */
  renderWidth: number
  onAspect: (index: number, aspect: number) => void
  onDrawn: (index: number) => void
  onError: (index: number, error: unknown) => void
}

/** Frees the canvases a page box holds. */
function emptyHolder(holder: HTMLElement): void {
  for (const canvas of holder.querySelectorAll("canvas")) releaseCanvas(canvas)
}

/**
 * Draws one page when it is within reach of the view, and gives its pixels back when it leaves (the viewer unmounts
 * it). A redraw at a new width keeps the old canvas on screen until the new one is complete, so a zoom never shows a
 * blank page.
 */
function useDrawnPage({ doc, index, renderWidth, holder, onAspect, onDrawn, onError, setFailed }: Pick<PdfPageProps, "doc" | "index" | "renderWidth" | "onAspect" | "onDrawn" | "onError"> & { holder: React.RefObject<HTMLDivElement | null>; setFailed: (failed: boolean) => void }): void {
  const page = useRef<PDFPageProxy | null>(null)
  useEffect(() => {
    let cancelled = false
    let draw: PageDraw | null = null
    const run = async () => {
      page.current = await doc.getPage(index + 1)
      if (cancelled) return
      const { width, height } = pageAspect(page.current)
      onAspect(index, height / width)
      draw = drawPage(page.current, renderWidth, window.devicePixelRatio)
      const canvas = await draw.promise
      if (cancelled || !holder.current) return releaseCanvas(canvas)
      emptyHolder(holder.current)
      holder.current.append(canvas)
      setFailed(false)
      onDrawn(index)
    }
    run().catch((error: unknown) => {
      if (cancelled || isCancellation(error)) return
      setFailed(true)
      onError(index, error)
    })
    return () => {
      cancelled = true
      draw?.cancel()
    }
  }, [doc, index, renderWidth, holder, onAspect, onDrawn, onError, setFailed])
  useEffect(() => {
    const box = holder.current
    return () => {
      if (box) emptyHolder(box)
      try { page.current?.cleanup() } catch { /* the document is already gone */ }
      page.current = null
    }
  }, [doc, index, holder])
}

/** One page of the PDF: a white box of the page's size at the current zoom, with its canvas drawn into it. */
export const PdfPage = memo(function PdfPage(props: PdfPageProps) {
  const { doc, index, total, width, height, top, left, renderWidth, onAspect, onDrawn, onError } = props
  const holder = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  useDrawnPage({ doc, index, renderWidth, holder, onAspect, onDrawn, onError, setFailed })
  return (
    <div
      data-testid="pdf-page"
      data-page={index + 1}
      role="img"
      aria-label={`Page ${index + 1} of ${total}`}
      style={{ width, height, top, left }}
      className="absolute overflow-hidden border border-[var(--separator)] bg-white"
    >
      <div ref={holder} className="absolute inset-0" />
      {failed && <p className="absolute inset-0 m-0 grid place-items-center px-4 text-center text-[length:var(--text-footnote)] text-neutral-600">This page couldn't be drawn.</p>}
    </div>
  )
})
