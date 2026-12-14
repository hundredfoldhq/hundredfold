import { useCallback, useEffect, useState } from "react"

/** Under this pane width Todo detail folds its properties rail into the top of Overview (spec 014 D11). */
export const RAIL_FOLD_WIDTH = 720

/**
 * The width of the element the returned ref is attached to, followed as it resizes, so the page lays
 * out by the pane it is in rather than the window (a Todo tab can sit in a narrow split). `null` until
 * it has been measured; a zero width (a hidden tab, a test DOM) counts as not measured, so a hidden
 * pane keeps the last layout it had rather than folding.
 */
export function usePaneWidth(): [(element: HTMLElement | null) => void, number | null] {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  const ref = useCallback((next: HTMLElement | null) => setElement(next), [])
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const measured = entries[entries.length - 1]?.contentRect.width ?? 0
      if (measured > 0) setWidth(measured)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [ref, width]
}
