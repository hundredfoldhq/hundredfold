/**
 * Tells the link what one input event did (P5): everything written while it is handled, and in the promises it starts, is
 * one action. The next event ends it, and so does the next turn of the event loop, so that two events are never one.
 */
import type { NoteLink } from './link'

const EVENTS = ['keydown', 'keyup', 'beforeinput', 'input', 'paste', 'cut', 'drop', 'dragend', 'compositionend', 'pointerdown', 'pointerup', 'click'] as const

/** Returns what stops it. The listeners are on the window, ahead of the editor's, whose menus can be outside it. */
export function markInput(link: Pick<NoteLink, 'act' | 'settle'>, on: Window = window): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = (): void => {
    clearTimeout(timer)
    timer = undefined
    link.settle()
  }
  const heard = (): void => {
    clearTimeout(timer)
    link.act()
    timer = setTimeout(settle)
  }
  for (const type of EVENTS) on.addEventListener(type, heard, { capture: true })
  return () => {
    for (const type of EVENTS) on.removeEventListener(type, heard, { capture: true })
    settle()
  }
}
