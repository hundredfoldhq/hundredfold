import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react"
import type { PDFDocumentProxy } from "pdfjs-dist"
import { PdfControls } from "@/components/pdf/pdf-controls"
import { PdfPage } from "@/components/pdf/pdf-page"
import { useElementSize, usePdfLayout, usePdfScroll, useSettledWidth, useStableCallback } from "@/components/pdf/use-pdf-layout"
import { PAGE_GUTTER, fitWidth, stepZoom } from "@/lib/pdf/page-geometry"
import { pageAspect } from "@/lib/pdf/render-page"

/** How long a zoom or a resize has to hold still before the visible pages are redrawn at the new size. */
const REDRAW_DELAY_MS = 180

/** The proportions of page 1, the estimate for every page that has not loaded; null until it has. */
function useFirstAspect(doc: PDFDocumentProxy): number | null {
  const [aspect, setAspect] = useState<{ doc: PDFDocumentProxy; value: number } | null>(null)
  useEffect(() => {
    let cancelled = false
    doc.getPage(1).then((page) => {
      const { width, height } = pageAspect(page)
      if (!cancelled) setAspect({ doc, value: height / width })
    }, () => { if (!cancelled) setAspect({ doc, value: 11 / 8.5 }) })
    return () => { cancelled = true }
  }, [doc])
  return aspect?.doc === doc ? aspect.value : null
}

interface PdfViewerProps {
  doc: PDFDocumentProxy
  name: string
  onFirstDrawn: () => void
  onPageError: (index: number, error: unknown) => void
}

type Direction = -1 | 1

export type PdfKeyAction = { page: number } | { zoom: Direction } | "fit"

/**
 * What a key does in the view, heard while focus is in it: PageUp and PageDown move a page, Home and End go to the
 * ends (`page` is 0-based), + and - zoom and 0 fits the width. The arrows are not taken (they scroll the pages, and a
 * PDF never joins a gallery that would want them), and nothing is taken while a modifier is held (Ctrl and - is the
 * browser's zoom). Null for any other key.
 */
export function pdfKeyAction(key: string, current: number, last: number): PdfKeyAction | null {
  switch (key) {
    case "PageDown": return { page: Math.min(last, current + 1) }
    case "PageUp": return { page: Math.max(0, current - 1) }
    case "Home": return { page: 0 }
    case "End": return { page: last }
    case "+": case "=": return { zoom: 1 }
    case "-": case "_": return { zoom: -1 }
    case "0": return "fit"
    default: return null
  }
}

/**
 * The pages of an open PDF, fitted to the view's width, scrolling vertically, with the controls under them. Only the
 * pages within a viewport of the view hold a canvas: the rest are space of the size they will be, and a page that
 * scrolls away gives its pixels back. The pages are the picture alone; there is no text layer, no annotation layer,
 * no link and no form, so nothing in the file can be clicked or can open anything.
 */
export function PdfViewer({ doc, name, onFirstDrawn, onPageError }: PdfViewerProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const view = useElementSize(scroller)
  const estimate = useFirstAspect(doc)
  const [zoom, setZoom] = useState(1)
  const width = Math.round(fitWidth(view.width) * zoom)
  const renderWidth = useSettledWidth(width, view.width > 0, REDRAW_DELAY_MS)
  const layout = usePdfLayout(doc.numPages, estimate ?? 11 / 8.5, width)
  const { reach, current, goTo } = usePdfScroll(scroller, layout)
  const drawnFirst = useRef(false)
  const onDrawn = useStableCallback((index: number) => {
    if (index !== 0 || drawnFirst.current) return
    drawnFirst.current = true
    onFirstDrawn()
  })
  const onError = useStableCallback(onPageError)
  const goToPage = useCallback((index: number) => {
    goTo(index)
    scroller.current?.focus({ preventScroll: true })
  }, [goTo])
  const zoomBy = useCallback((direction: Direction) => setZoom((value) => stepZoom(value, direction)), [])
  const fit = useCallback(() => setZoom(1), [])
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target instanceof HTMLInputElement) return
    const action = pdfKeyAction(event.key, current, doc.numPages - 1)
    if (!action) return
    event.preventDefault()
    if (action === "fit") fit()
    else if ("zoom" in action) zoomBy(action.zoom)
    else goToPage(action.page)
  }

  const column = Math.max(view.width, width + 2 * PAGE_GUTTER)
  const left = Math.max(PAGE_GUTTER, (column - width) / 2)
  const [first, last] = reach
  const mounted = estimate === null || renderWidth === 0 ? [] : Array.from({ length: Math.max(0, Math.min(last, doc.numPages - 1) - first + 1) }, (_, offset) => first + offset)
  return (
    <div data-testid="gateway-file-pdf-viewer" onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        tabIndex={0}
        role="region"
        aria-label={`${name}, page ${current + 1} of ${doc.numPages}. Page Up and Page Down move between pages; plus and minus zoom.`}
        data-testid="gateway-file-pdf-scroller"
        className="focus-outline relative min-h-0 flex-1 overflow-auto bg-[var(--bg-secondary)] outline-none"
      >
        <div style={{ width: column, height: layout.offsets[layout.offsets.length - 1] }} className="relative">
          {mounted.map((index) => (
            <PdfPage
              key={index}
              doc={doc}
              index={index}
              total={doc.numPages}
              width={width}
              height={layout.heights[index]}
              top={layout.offsets[index]}
              left={left}
              renderWidth={renderWidth}
              onAspect={layout.setAspect}
              onDrawn={onDrawn}
              onError={onError}
            />
          ))}
        </div>
      </div>
      <PdfControls page={current + 1} total={doc.numPages} zoom={zoom} onGoTo={(page) => goToPage(page - 1)} onZoom={zoomBy} onFit={fit} />
    </div>
  )
}
