import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { POPOVER_ESCAPE, PopoverEscape } from "../pickers/popover-escape"

/* The rail beside a Todo on a wide page. It stays at the top of the page while the page scrolls under it, is never
 * taller than the pane, and scrolls on its own past that. */

/** What the pane keeps from the rail: the crumbs and top padding above it at rest (68px), and a gap under it. */
export const RAIL_CLEARANCE = 80

/** Whether there is more in `ref` than it shows. */
function useOverflows(ref: React.RefObject<HTMLElement | null>): boolean {
  const [overflows, setOverflows] = useState(false)
  useEffect(() => {
    const box = ref.current
    if (!box || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => setOverflows(box.scrollHeight > box.clientHeight))
    observer.observe(box)
    // The content grows without the box changing once the box is at its tallest.
    if (box.firstElementChild) observer.observe(box.firstElementChild)
    return () => observer.disconnect()
  }, [ref])
  return overflows
}

export function RailScroll({ todoId, paneHeight, children }: {
  todoId: string
  /** The page's scroll container, measured; `null` until it has been. */
  paneHeight: number | null
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  // A wheel past the rail's end stays on the rail. One over a rail that fits is the page's: containing it there would
  // leave a pointer resting on the rail unable to scroll anything.
  const overflows = useOverflows(ref)
  // Another Todo's rail starts from its top, not where the last one was left.
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = 0
  }, [todoId])
  return (
    <aside className="sticky top-3 min-w-0 self-start pt-1">
      <div
        ref={ref}
        data-testid="task-rail-scroll"
        {...{ [POPOVER_ESCAPE]: "" }}
        className={`overflow-y-auto rounded-[var(--radius-lg)] bg-surface-secondary ${overflows ? "overscroll-contain" : ""}`}
        style={paneHeight === null ? undefined : { maxHeight: paneHeight - RAIL_CLEARANCE }}
      >
        <PopoverEscape value>{children}</PopoverEscape>
      </div>
    </aside>
  )
}
