import { useLayoutEffect, useState } from "react"

/** The width of an element, as it changes: how many days the Week view can show depends on the pane it is in, not the
 *  window. Null until it has been measured, and where nothing can measure it. */
export function usePaneWidth(ref: React.RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const pane = ref.current
    if (!pane) return
    const read = () => setWidth(pane.clientWidth > 0 ? pane.clientWidth : null)
    read()
    if (typeof ResizeObserver === "undefined") return
    const watch = new ResizeObserver(read)
    watch.observe(pane)
    return () => watch.disconnect()
  }, [ref])
  return width
}
