import type { KeyboardEvent as ReactKeyboardEvent } from "react"

const NOT_TYPED = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"])

/** Whether a held `key` is still writing where it is held: new lines in a box of several, spaces in any field. */
function stillTypes(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target instanceof HTMLTextAreaElement || target.isContentEditable) return true
  return key === " " && target instanceof HTMLInputElement && !NOT_TYPED.has(target.type)
}

const answers = (event: { key: string }) => event.key === "Enter" || event.key === " "

function swallow(event: KeyboardEvent | ReactKeyboardEvent) {
  if (stillTypes(event.target, event.key)) return
  event.preventDefault()
  event.stopPropagation()
}

/*
 * A held Enter or Space answers nothing it did not start on: only a fresh press answers. The press that opens a
 * question moves focus into it, so without this the same held key goes on to answer it, or to dismiss it unread.
 */

/**
 * For the whole app: the repeats of a key do nothing once focus has moved from where it went down, whatever moved it (a
 * dialog, a picker's next step, a panel). Held on the control it went down on, it repeats as before.
 */
export function guardHeldKeys(): () => void {
  let pressedOn: EventTarget | null = null
  const onKeyDown = (event: KeyboardEvent) => {
    if (!answers(event)) return
    if (!event.repeat) pressedOn = event.target
    else if (event.target !== pressedOn) swallow(event)
  }
  // Capture on the window: ahead of every handler the app has.
  window.addEventListener("keydown", onKeyDown, true)
  return () => window.removeEventListener("keydown", onKeyDown, true)
}

/**
 * For a dialog, on the capture phase: no repeat does anything inside one, wherever the key went down. A button of a
 * dialog can turn into its next question under the key still held ("Archive" into "Archive anyway").
 */
export function ignoreHeldKey(event: ReactKeyboardEvent) {
  if (event.repeat && answers(event)) swallow(event)
}
