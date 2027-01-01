import { useCallback, useEffect, useRef } from "react"

/**
 * Props for a box that takes the focus when the control holding it goes, as a "Try again" does once it has worked. Left
 * alone the focus would fall to the top of the document, where Escape no longer reaches the panel it was in.
 */
export function useKeptFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const held = useRef<Element | null>(null)
  // React sends no blur for an element it removes itself, so what was held then still is.
  const onFocus = useCallback((event: React.FocusEvent) => { held.current = event.target }, [])
  const onBlur = useCallback(() => { held.current = null }, [])
  useEffect(() => {
    const box = ref.current
    if (!box || !held.current || held.current.isConnected) return
    held.current = null
    if (document.activeElement !== document.body) return
    // Focusable for just this: a box that always was would take the clicks inside it, and lose the browser's own scroll keys.
    box.tabIndex = -1
    box.focus({ preventScroll: true })
    box.addEventListener("blur", () => box.removeAttribute("tabindex"), { once: true })
  })
  return { ref, onFocus, onBlur }
}
