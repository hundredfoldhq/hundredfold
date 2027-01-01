import { useCallback, useEffect, useRef } from "react"

/**
 * Holds what is typed between the key that opened the palette and its field taking the keyboard. The page's own
 * single keys are held for as long as the palette is open (the command dispatcher), so a letter typed then would be
 * lost, or land in whatever the page had focused: it is kept instead. That stretch covers the palette's chunk, its
 * dialog's chunk and the renders between them, so it ends only when the field says it has the focus, not when any
 * one of those arrives. Backspace takes the last letter back, and Escape closes the palette that has not shown yet,
 * as it will once it has.
 *
 * Returns the hand-over: it stops the listening and gives back what was typed, once. The field calls it as it takes
 * the focus, and the palette as it closes, so that no key is taken from a page with no palette coming. It can be
 * called before the listening starts: with the code already loaded the field mounts, and takes the focus, in the
 * same commit as its host and ahead of the host's effects.
 */
export function usePaletteTypeAhead(onCancel: () => void): () => string {
  const typed = useRef("")
  const stop = useRef<() => void>(() => {})
  const handedOver = useRef(false)
  useEffect(() => {
    if (handedOver.current) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === "Escape") {
        onCancel()
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === "Backspace") typed.current = typed.current.slice(0, -1)
      else if (e.key.length === 1) typed.current += e.key
      else return
      // Meant for the palette, not for a field the page happens to have focused.
      e.preventDefault()
    }
    window.addEventListener("keydown", onKeyDown)
    stop.current = () => window.removeEventListener("keydown", onKeyDown)
    return () => stop.current()
  }, [onCancel])
  return useCallback(() => {
    handedOver.current = true
    stop.current()
    const text = typed.current
    typed.current = ""
    return text
  }, [])
}
