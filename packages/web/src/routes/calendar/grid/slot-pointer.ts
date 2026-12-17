import { DAY_MIN } from "../time"
import { edgeScroll, hoursOf } from "./edge-scroll"
import { clickSlot, dragSlot } from "./slot"
import type { SlotState } from "./slot-state"

/** How far a press travels before it is a drag and not a click. */
const LIFT_PX = 5

/** What a press or a click on a card, or on hatching that can be selected, is not for: they are what the grid draws over empty time. */
const OWN = "[data-cal-item],[data-cal-slot]"

/** Whether a press or a click is on the column itself: React sends an event from a popover or a sheet rendered in a portal up
 *  through the card that opened it, and those are nobody's to start a slot with. */
const onColumn = (event: React.SyntheticEvent<HTMLElement>): boolean => event.currentTarget.contains(event.target as Node)

const forTheGrid = (event: React.SyntheticEvent<HTMLElement>, state: SlotState): boolean =>
  onColumn(event) && !state.menuOpen && !state.editor.isOpen && !(event.target as HTMLElement).closest(OWN)

/** The minute of the day under a pointer at `y`, in a column as it is on screen now. */
function minuteAt(column: HTMLElement, y: number): number {
  const { top, height } = column.getBoundingClientRect()
  return Math.min(DAY_MIN - 1, Math.max(0, ((y - top) / Math.max(1, height)) * DAY_MIN))
}

/** A mouse or pen press on empty time: a click is one slot, a drag another, and Escape or a cancel makes nothing. */
export function pressOnColumn(state: SlotState, sheet: boolean, event: React.PointerEvent<HTMLElement>, day: string): void {
  state.touched.current = event.pointerType === "touch"
  // A phone's sheet is for a tap; a pointer drag there would catch the scroll.
  if (event.button !== 0 || event.pointerType === "touch" || sheet || !forTheGrid(event, state)) return
  const column = event.currentTarget
  const [startX, startY] = [event.clientX, event.clientY]
  const from = minuteAt(column, startY)
  let dragging = false
  let lastY = startY
  const draw = () => state.setSlot(dragSlot(day, from, minuteAt(column, lastY)))
  const edge = edgeScroll(draw)
  const finish = (commit: boolean) => {
    edge.stop()
    window.removeEventListener("pointermove", onMove)
    window.removeEventListener("pointerup", onUp)
    window.removeEventListener("pointercancel", onCancel)
    window.removeEventListener("keydown", onKey)
    if (!commit) return state.setSlot(null)
    state.open(dragging ? dragSlot(day, from, minuteAt(column, lastY)) : clickSlot(day, from))
  }
  const onMove = (pointer: PointerEvent) => {
    lastY = pointer.clientY
    if (!dragging && Math.hypot(pointer.clientX - startX, pointer.clientY - startY) < LIFT_PX) return
    dragging = true
    pointer.preventDefault()
    state.setMenuOpen(false)
    draw()
    edge.at(hoursOf(column), lastY)
  }
  const onUp = (pointer: PointerEvent) => {
    lastY = pointer.clientY
    finish(true)
  }
  const onCancel = () => finish(false)
  const onKey = (pressed: KeyboardEvent) => {
    if (pressed.key === "Escape") finish(false)
  }
  window.addEventListener("pointermove", onMove, { passive: false })
  window.addEventListener("pointerup", onUp)
  window.addEventListener("pointercancel", onCancel)
  window.addEventListener("keydown", onKey)
}

/** A tap, which a scroll never makes: it is one slot, thirty minutes long, and opens the sheet. */
export function tapOnColumn(state: SlotState, sheet: boolean, event: React.MouseEvent<HTMLElement>, day: string): void {
  if (!(sheet || state.touched.current) || !forTheGrid(event, state)) return
  state.open(clickSlot(day, minuteAt(event.currentTarget, event.clientY)))
}
