import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { currentPageOf, pageAt, pageHeight, pageOffsets, windowOf } from "@/lib/pdf/page-geometry"

/** The size of an element's content box, kept up to date as it is resized. */
export function useElementSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => setSize((previous) => previous.width === element.clientWidth && previous.height === element.clientHeight ? previous : { width: element.clientWidth, height: element.clientHeight })
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return size
}

/**
 * The width pages are drawn at, which follows `width` once it has held still for `ms`: a zoom that stretches the boxes
 * at once and redraws the canvases when the reader has stopped, not at every step. It is 0 until the view has a size,
 * so the first draw is at the size the page will have rather than at a guess that is redrawn a moment later.
 */
export function useSettledWidth(width: number, measured: boolean, ms: number): number {
  const [settled, setSettled] = useState(0)
  useEffect(() => {
    if (!measured) return
    if (settled === 0) return setSettled(width)
    const timer = window.setTimeout(() => setSettled(width), ms)
    return () => window.clearTimeout(timer)
  }, [width, measured, ms, settled])
  return settled
}

export interface PdfLayout {
  heights: number[]
  offsets: number[]
  /** Records a page's proportions (height over width) once it has loaded, and re-lays the pages out when they differ from the estimate. */
  setAspect: (index: number, aspect: number) => void
}

/**
 * Where every page sits at `width`. A page not loaded yet is the first page's proportions, and is corrected when it
 * loads: no page is fetched to find out, so a 1,000-page file costs one page to lay out.
 */
export function usePdfLayout(count: number, estimate: number, width: number): PdfLayout {
  const aspects = useRef(new Map<number, number>())
  const [version, setVersion] = useState(0)
  const setAspect = useCallback((index: number, aspect: number) => {
    const known = aspects.current.get(index) ?? estimate
    aspects.current.set(index, aspect)
    if (Math.abs(known - aspect) > 1e-3) setVersion((value) => value + 1)
  }, [estimate])
  const heights = useMemo(
    () => Array.from({ length: count }, (_, index) => pageHeight(width, aspects.current.get(index) ?? estimate)),
    // `version` is the map's own change: it is read inside, so the list is rebuilt when it moves.
    [count, estimate, width, version],
  )
  const offsets = useMemo(() => pageOffsets(heights), [heights])
  return useMemo(() => ({ heights, offsets, setAspect }), [heights, offsets, setAspect])
}

export interface PdfScroll {
  /** First and last index of the pages that hold a canvas. */
  reach: readonly [number, number]
  /** 0-based index of the page the reader is on. */
  current: number
  goTo: (index: number) => void
}

type Anchor = { index: number; fraction: number }

/** Calls `measure` once a frame while the view scrolls, and keeps `anchor` at the place the reader is in the document. */
function useScrollListener(scroller: RefObject<HTMLElement | null>, latest: RefObject<Pick<PdfLayout, "heights" | "offsets">>, anchor: RefObject<Anchor | null>, measure: () => void): void {
  const frame = useRef(0)
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const onScroll = () => {
      const { heights, offsets } = latest.current
      const index = pageAt(offsets, heights, element.scrollTop)
      anchor.current = { index, fraction: heights[index] ? (element.scrollTop - offsets[index]) / heights[index] : 0 }
      if (!frame.current) frame.current = window.requestAnimationFrame(() => { frame.current = 0; measure() })
    }
    element.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      element.removeEventListener("scroll", onScroll)
      window.cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [scroller, latest, anchor, measure])
}

/**
 * What the scroll position says: which pages are within a viewport of the view (and so hold a canvas), which one the
 * reader is on, and a way to move. A change of layout (a zoom, a resize, a page that is not the size that was assumed)
 * keeps the reader at the same place in the same page, so the page under them does not jump.
 */
export function usePdfScroll(scroller: RefObject<HTMLElement | null>, layout: Pick<PdfLayout, "heights" | "offsets">): PdfScroll {
  const [reach, setReach] = useState<readonly [number, number]>([0, 0])
  const [current, setCurrent] = useState(0)
  const latest = useRef(layout)
  // Where the reader is, as a page and how far down it: null until they have scrolled, so a fresh view stays at the top.
  const anchor = useRef<Anchor | null>(null)

  const measure = useCallback(() => {
    const element = scroller.current
    if (!element) return
    const { heights, offsets } = latest.current
    const view = element.clientHeight
    const next = windowOf(offsets, heights, element.scrollTop, view, view)
    setReach((previous) => previous[0] === next[0] && previous[1] === next[1] ? previous : next)
    setCurrent(currentPageOf(offsets, heights, element.scrollTop, view))
  }, [scroller])

  useLayoutEffect(() => {
    latest.current = layout
    const element = scroller.current
    if (!element) return
    if (anchor.current) {
      const { index, fraction } = anchor.current
      const wanted = layout.offsets[index] + fraction * (layout.heights[index] ?? 0)
      if (Number.isFinite(wanted) && Math.abs(element.scrollTop - wanted) > 1) element.scrollTop = wanted
    }
    measure()
  }, [layout, scroller, measure])

  useScrollListener(scroller, latest, anchor, measure)

  const goTo = useCallback((index: number) => {
    const element = scroller.current
    const { offsets, heights } = latest.current
    if (!element || index < 0 || index >= heights.length) return
    element.scrollTop = offsets[index]
    anchor.current = { index, fraction: 0 }
    setCurrent(index)
    measure()
  }, [scroller, measure])

  return { reach, current, goTo }
}

/** A function that keeps its identity across renders and always calls the latest one given: for a handler a memoised child lists as a dependency. */
export function useStableCallback<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(fn)
  useLayoutEffect(() => { latest.current = fn })
  return useCallback((...args: Args) => latest.current(...args), [])
}
