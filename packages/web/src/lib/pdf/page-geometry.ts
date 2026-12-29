/**
 * The arithmetic of laying PDF pages out and drawing them, apart from any DOM or pdf.js so that it can be tested and so
 * that the Files tab's thumbnail draws with the same caps.
 */

/** A page is drawn at most this wide on a large screen, in CSS pixels; a wider window leaves margins. */
export const MAX_FIT_WIDTH = 1100
/** The space beside a page, and between two pages, in CSS pixels. */
export const PAGE_GUTTER = 8
export const PAGE_GAP = 12

/** Device pixels per CSS pixel a page's canvas is drawn at, at most. A third pixel per pixel is invisible on a page of text and costs memory. */
export const MAX_DEVICE_PIXEL_RATIO = 2
/** The most pixels one page's canvas holds (about 32 MB of pixel data), whatever the zoom: a phone's canvas budget is shared with everything else it draws. */
export const MAX_CANVAS_PIXELS = 8_000_000

export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 4
const ZOOM_STEPS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]

/** The width a page is drawn at when it fits the view: the view's width less its gutters, no wider than `MAX_FIT_WIDTH`. */
export function fitWidth(viewWidth: number): number {
  return Math.max(120, Math.min(MAX_FIT_WIDTH, viewWidth - 2 * PAGE_GUTTER))
}

/** The next zoom step in `direction`, from any zoom (one set by a gesture or a stale value is between steps); unchanged at either end. */
export function stepZoom(zoom: number, direction: -1 | 1): number {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > zoom + 1e-6) ?? MAX_ZOOM
  return [...ZOOM_STEPS].reverse().find((step) => step < zoom - 1e-6) ?? MIN_ZOOM
}

/** Canvas pixels per CSS pixel for a page drawn `cssWidth` by `cssHeight`: the device's ratio, capped, and lowered further for a page too big to hold at it. */
export function backingScale(cssWidth: number, cssHeight: number, devicePixelRatio: number): number {
  const wanted = Math.max(1, Math.min(devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO))
  const area = Math.max(1, cssWidth * cssHeight)
  return Math.min(wanted, Math.sqrt(MAX_CANVAS_PIXELS / area))
}

/** A page's height at `width`, from its own proportions (`aspect` is height over width). */
export const pageHeight = (width: number, aspect: number): number => Math.round(width * aspect)

/** Where each page starts, top to bottom, with the total height last: `heights` laid out with `PAGE_GAP` between pages and `PAGE_GUTTER` above and below. */
export function pageOffsets(heights: readonly number[]): number[] {
  const offsets: number[] = []
  let at = PAGE_GUTTER
  for (const height of heights) {
    offsets.push(at)
    at += height + PAGE_GAP
  }
  offsets.push(heights.length === 0 ? 2 * PAGE_GUTTER : at - PAGE_GAP + PAGE_GUTTER)
  return offsets
}

/** The index of the page that holds `y`, or the nearest one when it is in a gap or past either end. */
export function pageAt(offsets: readonly number[], heights: readonly number[], y: number): number {
  let low = 0
  let high = heights.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (offsets[mid] <= y) low = mid
    else high = mid - 1
  }
  return Math.max(0, low)
}

/** The pages (first and last index) within `margin` of the viewport `[scrollTop, scrollTop + viewHeight]`: the ones that hold a canvas. */
export function windowOf(offsets: readonly number[], heights: readonly number[], scrollTop: number, viewHeight: number, margin: number): readonly [number, number] {
  if (heights.length === 0) return [0, -1]
  const first = pageAt(offsets, heights, scrollTop - margin)
  const last = pageAt(offsets, heights, scrollTop + viewHeight + margin)
  return [first, last]
}

/**
 * The page the reader is on: the one holding the line a third of the way down the view (so Next, which puts a page's
 * top at the view's top, lands on that page), and the last page when scrolled to the end of a tall document.
 */
export function currentPageOf(offsets: readonly number[], heights: readonly number[], scrollTop: number, viewHeight: number): number {
  if (heights.length === 0) return 0
  const total = offsets[offsets.length - 1]
  if (scrollTop + viewHeight >= total - 1 && scrollTop > 0) return heights.length - 1
  return pageAt(offsets, heights, scrollTop + viewHeight / 3)
}

/** `page` clamped to the document's pages, 1-based; null when the text is not a number. */
export function clampPage(text: string | number, total: number): number | null {
  // `Number("")` is 0, which would clamp an empty field to page 1.
  const value = typeof text === "number" ? text : text.trim() === "" ? NaN : Number(text)
  if (!Number.isFinite(value) || total < 1) return null
  return Math.min(total, Math.max(1, Math.trunc(value)))
}
