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
    // Moved by what it is off by, so it is right whatever its fixed position is measured from.
    const place = () => {
      const to = row.getBoundingClientRect()
      const at = box.getBoundingClientRect()
      box.style.left = `${(parseFloat(box.style.left) || 0) + to.left - at.left}px`
      box.style.top = `${(parseFloat(box.style.top) || 0) + to.top - at.top}px`
    }
    place()
    document.addEventListener("scroll", place, true)
    window.addEventListener("resize", place)
    // Rows above the anchor can arrive or grow while the picker is open, which moves it without a scroll.
    const content = row.closest(`[${POPOVER_ESCAPE}]`)?.firstElementChild
    const observer = content && typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null
    if (content) observer?.observe(content)
    return () => {
      document.removeEventListener("scroll", place, true)
      window.removeEventListener("resize", place)
      observer?.disconnect()
    }
  }, [])
  return <div ref={ref} data-testid="popover-carrier" className="fixed left-0 top-0 z-30 size-0">{children}</div>
}

export function EscapesClipping({ children }: { children: ReactNode }) {
  return useContext(PopoverEscape) ? <Carrier>{children}</Carrier> : children
}
