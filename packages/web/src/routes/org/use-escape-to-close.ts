import { useEffect, useRef } from "react"

/**
 * Escape closes the open panel, unless something inside it already took the key: a dialog dismissing
 * itself marks the event as handled, and that dismissal must not also close the panel and drop the
 * unsaved edit beneath it.
 */
export function useEscapeToClose(open: boolean, close: () => void): void {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!open) return
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented) latest.current()
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [open])
}
