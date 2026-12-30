import type { KeyboardEvent } from "react"

const NOT_TYPED = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"])

/** Whether a held `key` is still writing where it is held: new lines in a box of several, spaces in any field. */
function stillTypes(target: EventTarget, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target instanceof HTMLTextAreaElement || target.isContentEditable) return true
  return key === " " && target instanceof HTMLInputElement && !NOT_TYPED.has(target.type)
}

/**
 * The repeats of a held Enter or Space do nothing: only a fresh press answers. The press that opens a question also
 * moves focus into it, so without this the same held key goes on to answer it (or to dismiss it unread). Goes on the
 * capture phase of whatever holds the question, so no handler or default action inside sees the repeat.
 */
export function ignoreHeldKey(event: KeyboardEvent) {
  if (!event.repeat || (event.key !== "Enter" && event.key !== " ")) return
  if (stillTypes(event.target, event.key)) return
  event.preventDefault()
  event.stopPropagation()
}
