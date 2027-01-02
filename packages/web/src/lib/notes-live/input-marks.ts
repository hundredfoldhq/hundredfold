/**
 * Tells the link what one input event did (P5): everything written while it is handled, and in the promises it starts, is
 * one action. The next event ends it, and so does the next turn of the event loop, so that two events are never one.
 *
 * A cut is the exception: the editor writes it once the clipboard has answered. Its action stays open until that write,
 * and the events that only finish the key or the press that made it do not end it.
 *
 * On the canvas a press is another: a shape or a line drawn by dragging is written as the pointer moves, so one action
 * runs from the press to the release, or to whatever shows that no release is coming.
 */
import type { NoteLink } from './link'

const EVENTS = ['keydown', 'keyup', 'beforeinput', 'input', 'paste', 'cut', 'drop', 'dragend', 'compositionend', 'pointerdown', 'pointerup', 'click'] as const

/** What only ends a key or a press already heard. */
const TRAILING = new Set<string>(['keyup', 'input', 'pointerup', 'click'])
/** Where a press starts something that lasts until it is let go. */
const CANVAS = '.affine-edgeless-viewport'
/** What ends such a press. A browser's own drag ends with a drop, and not every browser says that the press is over. */
const LET_GO = ['pointerup', 'pointercancel', 'blur', 'contextmenu', 'dragstart'] as const
/** How long a cut may take to be written. */
const CUT_MS = 1000

/** Returns what stops it. The listeners are on the window, ahead of the editor's, whose menus can be outside it. */
export function markInput(link: Pick<NoteLink, 'act' | 'settle'>, on: Window = window): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let cutting = false
  let held = false
  const settle = (): void => {
    clearTimeout(timer)
    timer = undefined
    cutting = false
    held = false
    link.settle()
  }
  const later = (after = 0): void => {
    clearTimeout(timer)
    timer = setTimeout(settle, after)
  }
  const heard = (event: Event): void => {
    const { type } = event
    // A key pressed with the pointer held, and the like, belongs to the press.
    if (held && type !== 'pointerdown') return
    if (cutting && TRAILING.has(type)) return
    if (type === 'pointerdown' && event.target instanceof Element && event.target.closest(CANVAS)) {
      settle()
      link.act()
      held = true
      return
    }
    cutting = type === 'cut'
    link.act(cutting ? () => later() : undefined)
    later(cutting ? CUT_MS : 0)
  }
  // What is written as the press is let go is still part of it.
  const letGo = (event: Event): void => {
    // A field that loses the focus is heard here too, and ends nothing.
    if (!held || (event.type === 'blur' && event.target instanceof Element)) return
    later()
  }
  const moved = (event: Event): void => {
    if (held && (event as PointerEvent).buttons === 0) later()
  }
  for (const type of EVENTS) on.addEventListener(type, heard, { capture: true })
  for (const type of LET_GO) on.addEventListener(type, letGo, { capture: true })
  on.addEventListener('pointermove', moved, { capture: true, passive: true })
  return () => {
    for (const type of EVENTS) on.removeEventListener(type, heard, { capture: true })
    for (const type of LET_GO) on.removeEventListener(type, letGo, { capture: true })
    on.removeEventListener('pointermove', moved, { capture: true })
    settle()
  }
}
