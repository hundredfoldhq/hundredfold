import { useCallback, useRef } from "react"
import { EDGE_GUTTER_PX } from "./use-edge-back-gesture"

/**
 * Hands a tap back to whatever the gutter is covering.
 *
 * The gutter has to be hit-testable for its `touch-action` to count — an element
 * the browser skips during hit testing contributes nothing — so it necessarily
 * intercepts the taps that land in it, and has to pass them on.
 */
function forwardTap(event: React.MouseEvent<HTMLElement>): void {
  const gutter = event.currentTarget
  gutter.style.pointerEvents = "none"
  const covered = document.elementFromPoint(event.clientX, event.clientY)
  gutter.style.pointerEvents = ""
  if (covered instanceof HTMLElement) covered.click()
}

/** The gutter's click: a tap to hand on, unless it is the click a finished drag
 *  leaves behind on whatever sat under the finger. Set `dragged` while dragging. */
export function useGutterTap() {
  const dragged = useRef(false)
  const onGutterTap = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (!dragged.current) return forwardTap(event)
    dragged.current = false
  }, [])
  return { dragged, onGutterTap }
}

/**
 * The strip the back gesture lives or dies on. Without an element declaring
 * `touch-action` over the gutter, the browser claims the drag as a pan a few
 * pixels in and cancels the pointer stream mid-gesture. `pan-y` concedes exactly
 * the scroll and keeps the horizontal, and it covers only the gutter, so nothing
 * mid-screen changes.
 */
export function EdgeGutter({ onClick }: { onClick: (event: React.MouseEvent<HTMLElement>) => void }) {
  return (
    <div
      aria-hidden
      data-testid="edge-back-gutter"
      onClick={onClick}
      style={{ width: EDGE_GUTTER_PX }}
      className="fixed bottom-0 left-0 top-0 z-10 touch-pan-y"
    />
  )
}
