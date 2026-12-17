import { useSyncExternalStore } from "react"
import { parseView, type ViewMode } from "./model"

/* What the sidebar and the tab share: whose calendar, and where the tab is looking. It lives as long as the
 * app does, so closing the tab and opening it again comes back to the same week. */

export interface CalendarUi {
  /** Undefined is the caller's own calendar, which is what the gateway is asked for with no owner. */
  owner?: string
  /** The first day the tab shows; undefined follows today. */
  anchor?: string
  mode: ViewMode
  /** A block to bring into view and open, once. */
  focusBlock?: string
  /** A repeating Todo to open in the list of repeats, once. */
  focusSeries?: string
  /** A new repeating Todo to make as a sub-Todo of this Todo, opened once with it filled in (from the Todo's page). */
  newSeriesUnder?: { id: string; title: string; board: string }
}

const START: CalendarUi = { mode: "week" }

let state = START
const listeners = new Set<() => void>()

export function setCalendarUi(patch: Partial<CalendarUi>): void {
  // A view kept by an earlier release may be one that is gone: the 7-day view opens Week.
  state = { ...state, ...patch, ...("mode" in patch ? { mode: parseView(patch.mode) } : {}) }
  for (const listener of listeners) listener()
}

export function resetCalendarUi(): void {
  setCalendarUi({ ...START, owner: undefined, anchor: undefined, focusBlock: undefined, focusSeries: undefined, newSeriesUnder: undefined })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useCalendarUi = (): CalendarUi => useSyncExternalStore(subscribe, () => state)
