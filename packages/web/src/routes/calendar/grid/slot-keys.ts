import type { DayModel } from "../model"
import { zoned } from "../time"
import { firstSlot, moveSlot, resizeSlot, shiftSlotDay, SLOT_STEP, type Slot } from "./slot"
import type { SlotState } from "./slot-state"

/** Up and Down move the slot by a quarter hour; Left and Right change its day. */
const ARROWS: Record<string, [minutes: number, days: number]> = { ArrowUp: [-SLOT_STEP, 0], ArrowDown: [SLOT_STEP, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }

/** Where an arrow puts the slot: a day along, or a quarter hour up or down, which Shift makes a change of length. */
function moved(slot: Slot, [minutes, by]: [number, number], shift: boolean, days: readonly DayModel[]): Slot {
  if (by !== 0) return shiftSlotDay(slot, by, days.map((day) => day.day))
  return shift ? resizeSlot(slot, minutes) : moveSlot(slot, minutes)
}

/** What a key does to the slot: Enter opens its menu, Escape drops it, and the arrows move it. */
export function slotKey(state: SlotState, days: readonly DayModel[], now: number, zone: string, event: React.KeyboardEvent<HTMLElement>): void {
  const { slot } = state
  if (state.menuOpen || state.editor.isOpen) return
  const arrow = ARROWS[event.key]
  const wanted = event.key === "Escape" ? slot : event.key === "Enter" ? slot : arrow
  if (!wanted) return
  event.preventDefault()
  if (event.key === "Escape") return state.setSlot(null)
  if (event.key === "Enter") {
    state.picked.current = false
    return state.setMenuOpen(true)
  }
  state.setSlot(slot && arrow ? moved(slot, arrow, event.shiftKey, days) : firstSlot(days, zoned(now, zone).minute))
}
