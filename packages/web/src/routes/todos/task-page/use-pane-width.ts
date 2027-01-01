import { useCallback, useEffect, useState } from "react"

/** Under this pane width Todo detail folds its properties rail into a disclosure above the description (spec 014 D11). */
export const RAIL_FOLD_WIDTH = 720

/** From this pane width Todo detail has its wide side padding. */
const ROOMY_WIDTH = 672

/**
 * Todo detail's side padding for a measured pane; one not measured yet is taken for a wide one, as the rail takes it.
 * By measure and not by a container query on the scroll container: WebKit (the Linux and macOS apps) lays such a container
 * out once before it has styled what was just put in it, and the page, short for that moment, loses its scroll offset.
 */
export const panePadding = (paneWidth: number | null): string => (paneWidth === null || paneWidth >= ROOMY_WIDTH ? "px-10" : "px-6")

/**
 * The width of the element the returned ref is attached to, followed as it resizes, so the page lays
 * out by the pane it is in rather than the window (a Todo tab can sit in a narrow split). `null` until
 * it has been measured, and the height with it; a zero width (a hidden tab, a test DOM) counts as not measured, so a hidden
 * pane keeps the last layout it had rather than folding. The width is the border box: the page's
 * side padding is part of the pane, so it must not count against the threshold.
 *
 * Where the folded layout is the shorter one, attach it to the scroll container rather than to content
 * inside it: a vertical scrollbar narrows the content, so the unfolded page would scroll and fold, the
 * folded one would not and unfold, every frame.
 */
export function usePaneWidth(): [(element: HTMLElement | null) => void, number | null, number | null] {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  const [height, setHeight] = useState<number | null>(null)
  const ref = useCallback((next: HTMLElement | null) => setElement(next), [])
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const [measured, tall] = outerSize(entries[entries.length - 1])
      if (measured > 0) setWidth(measured)
      if (tall > 0) setHeight(tall)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [ref, width, height]
}

function outerSize(entry: ResizeObserverEntry | undefined): [width: number, height: number] {
  if (!entry) return [0, 0]
  const border = entry.borderBoxSize?.[0]
  return [border?.inlineSize ?? entry.contentRect.width, border?.blockSize ?? entry.contentRect.height]
}
