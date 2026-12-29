import type { PDFPageProxy } from "pdfjs-dist"
import { backingScale, pageHeight } from "@/lib/pdf/page-geometry"

/** A page's proportions at scale 1, rotation applied: what a placeholder is sized from before the page is drawn. */
export function pageAspect(page: PDFPageProxy): { width: number; height: number } {
  const view = page.getViewport({ scale: 1 })
  return { width: view.width, height: view.height }
}

export interface PageDraw {
  /** The drawn canvas, sized in CSS pixels to fill its box. Rejects when cancelled, with a `RenderingCancelledException`. */
  promise: Promise<HTMLCanvasElement>
  /** Stops the render. */
  cancel: () => void
}

/** Frees a canvas's backing store: setting its size to 0 is what releases the pixels, where removing the node only drops the reference. */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0
  canvas.height = 0
  canvas.remove()
}

/**
 * Draws `page` into a new canvas `cssWidth` CSS pixels wide, on the page itself and nothing over it: no text layer,
 * no annotation layer, no links. The backing store is the device's pixel ratio capped (see `backingScale`), and is
 * lowered for a page too large to hold at it.
 */
export function drawPage(page: PDFPageProxy, cssWidth: number, devicePixelRatio: number): PageDraw {
  const natural = pageAspect(page)
  const cssHeight = pageHeight(cssWidth, natural.height / natural.width)
  const ratio = backingScale(cssWidth, cssHeight, devicePixelRatio)
  const viewport = page.getViewport({ scale: (cssWidth / natural.width) * ratio })
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  canvas.style.width = "100%"
  canvas.style.height = "100%"
  canvas.style.display = "block"
  const task = page.render({ canvas, viewport })
  return {
    promise: task.promise.then(() => canvas, (error: unknown) => { releaseCanvas(canvas); throw error }),
    cancel: () => task.cancel(),
  }
}
