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
  /** The day the Agenda's Next went on from: it goes past the line that holds it. It goes with one `anchor`, and the next one clears it. */
  after?: string
  /** How many times the tab has been asked to go to a day: Today asks again when `anchor` is still undefined. The list reads it to scroll. */
  moved: number
  /** The day at the top of the Agenda list, which it says and which Next and Previous step from. */
  listTop?: string
  /** A block to bring into view and open, once. */
  focusBlock?: string
  /** A repeating Todo to open in the list of repeats, once. */
  focusSeries?: string
  /** A new repeating Todo to make as a sub-Todo of this Todo, opened once with it filled in (from the Todo's page). */
  newSeriesUnder?: { id: string; title: string; board: string }
}

const START: CalendarUi = { mode: "week", moved: 0 }

let state = START
const listeners = new Set<() => void>()

export function setCalendarUi(patch: Partial<CalendarUi>): void {
  // A view kept by an earlier release may be one that is gone: the 7-day view opens Week.
  state = {
    ...state, ...patch, ...("mode" in patch ? { mode: parseView(patch.mode) } : {}),
    ...("anchor" in patch ? { moved: state.moved + 1, after: patch.after } : {}),
  }
  for (const listener of listeners) listener()
}

export function resetCalendarUi(): void {
  setCalendarUi({ ...START, owner: undefined, anchor: undefined, listTop: undefined, focusBlock: undefined, focusSeries: undefined, newSeriesUnder: undefined })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useCalendarUi = (): CalendarUi => useSyncExternalStore(subscribe, () => state)

/** What the store holds now, for what is not a component. */
export const calendarUiNow = (): CalendarUi => state
