import type { WorkItemCompactWire } from "@/lib/api"
import { browserTimeZone, formatTodoDate, startsLater } from "@/lib/todo-dates"
import { formatDispatch } from "@/lib/schedule-time"

/* Whether the board's card menu offers Dispatch on a card, and in what state.
 * The row is the Todo page's Dispatch button (the same `api.dispatchTodo` call), so the gateway's own rules stay
 * the ones that decide; this only keeps the menu from offering what the gateway would refuse at once:
 *  - a Todo being worked (executing) or closed (done, cancelled) offers none;
 *  - a Todo whose start date is still ahead is shown disabled, saying when it starts, unless it is armed to dispatch then:
 *    its press starts it now, and the row says when it would have;
 *  - a Todo already being dispatched from the board is shown disabled until that settles. */

export interface CardDispatchRow {
  disabled: boolean
  /** The row's words when they are not just "Dispatch" (an armed Todo's press is "Dispatch now"). */
  label?: string
  reason?: string
}

const NO_DISPATCH = new Set(["executing", "done", "cancelled"])

export function cardDispatchRow(item: WorkItemCompactWire, pending: boolean, now = Date.now(), zone = browserTimeZone()): CardDispatchRow | null {
  if (NO_DISPATCH.has(item.status)) return null
  if (pending) return { disabled: true, reason: "Starting Dispatcher…" }
  if (item.status === "backlog" && item.scheduledDispatch) {
    return { disabled: false, label: "Dispatch now", reason: `Dispatches ${formatDispatch(item, item.scheduledDispatch.at, zone, new Date(now))}` }
  }
  if (item.status === "backlog" && item.startAt && startsLater(item.startAt, item.startDateOnly === true, zone, now)) {
    return { disabled: true, reason: `Starts ${formatTodoDate(item.startAt, item.startDateOnly === true, zone)}` }
  }
  return { disabled: false }
}
