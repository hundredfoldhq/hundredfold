/**
 * Tells the link what one input event did (P5): everything written while it is handled, and in the promises it starts, is
 * one action. The next event ends it, and so does the next turn of the event loop, so that two events are never one.
 *
 * A cut is the exception: the editor writes it once the clipboard has answered. Its action stays open until that write,
 * and the events that only finish the key or the press that made it do not end it.
 */
import type { NoteLink } from './link'

const EVENTS = ['keydown', 'keyup', 'beforeinput', 'input', 'paste', 'cut', 'drop', 'dragend', 'compositionend', 'pointerdown', 'pointerup', 'click'] as const

/** What only ends a key or a press already heard. */
const TRAILING = new Set<string>(['keyup', 'input', 'pointerup', 'click'])
/** How long a cut may take to be written. */
const CUT_MS = 1000

/** Returns what stops it. The listeners are on the window, ahead of the editor's, whose menus can be outside it. */
export function markInput(link: Pick<NoteLink, 'act' | 'settle'>, on: Window = window): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let cutting = false
  const settle = (): void => {
    clearTimeout(timer)
    timer = undefined
    cutting = false
    link.settle()
  }
  const later = (after = 0): void => {
    clearTimeout(timer)
    timer = setTimeout(settle, after)
  }
  const heard = ({ type }: Event): void => {
    if (cutting && TRAILING.has(type)) return
    cutting = type === 'cut'
    link.act(cutting ? () => later() : undefined)
    later(cutting ? CUT_MS : 0)
  }
  for (const type of EVENTS) on.addEventListener(type, heard, { capture: true })
  return () => {
    for (const type of EVENTS) on.removeEventListener(type, heard, { capture: true })
    settle()
  }
}
