import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react"

/* A picker popover is drawn on its own row, and is wider than the Todo's rail: inside a rail that scrolls on its own it
 * would be cut off at the rail's edges. There it is carried by a fixed, sizeless box kept on the row, so it is placed as
 * it is everywhere else and no scroll area between it and the page clips it. It stays where it was in the document, so
 * the keyboard order and the presses inside and outside it are as they were. */

/** On inside a scroll area that must not clip its pickers; the area carries `POPOVER_ESCAPE` too. */
export const PopoverEscape = createContext(false)

export const POPOVER_ESCAPE = "data-popover-escape"

/** Keeps a fixed box on its parent's top left corner, and brings a parent scrolled out of sight back first. */
function Carrier({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = ref.current
    const row = box?.parentElement
    if (!box || !row) return
    row.scrollIntoView?.({ block: "nearest" })
    // Looked at every frame for as long as the picker is open: a row moves with no scroll and no resize of anything near
    // it when the sidebar folds away, a split is dragged or a line arrives above it, and no one event covers those.
    let frame = 0
    const follow = () => {
      // Moved by what it is off by, so it is right whatever its fixed position is measured from.
      const to = row.getBoundingClientRect()
      const at = box.getBoundingClientRect()
      if (to.left !== at.left) box.style.left = `${(parseFloat(box.style.left) || 0) + to.left - at.left}px`
      if (to.top !== at.top) box.style.top = `${(parseFloat(box.style.top) || 0) + to.top - at.top}px`
      frame = requestAnimationFrame(follow)
    }
    follow()
    return () => cancelAnimationFrame(frame)
  }, [])
  return <div ref={ref} data-testid="popover-carrier" className="fixed left-0 top-0 z-30 size-0">{children}</div>
}

export function EscapesClipping({ children }: { children: ReactNode }) {
  return useContext(PopoverEscape) ? <Carrier>{children}</Carrier> : children
}
