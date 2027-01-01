import type { WorkItemCompactWire } from "@/lib/api"
import { browserTimeZone, formatTodoDate, startsLater } from "@/lib/todo-dates"
import { formatDispatch } from "@/lib/schedule-time"
import { agentOf } from "../assignee-circles"

/* Whether the board's card menu offers Dispatch on a card, and in what state.
 * The row is the Todo page's Dispatch button (the same `api.dispatchTodo` call), so the gateway's own rules stay
 * the ones that decide; this only keeps the menu from offering what the gateway would refuse at once:
 *  - a Todo on a personal board starts the employee it is given to, one of its person's own, so without one it offers none;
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

/** Where a Todo is being worked or is over: nothing to start. */
export const NO_DISPATCH = new Set(["executing", "done", "cancelled"])

/** Whether the card offers Dispatch at all, in any state. */
const isDispatchable = (item: WorkItemCompactWire): boolean =>
  !NO_DISPATCH.has(item.status) && (!item.personalBoard || agentOf(item.assignee) !== null)

export function cardDispatchRow(item: WorkItemCompactWire, pending: boolean, now = Date.now(), zone = browserTimeZone(), viewer: "operator" | "member" = "operator"): CardDispatchRow | null {
  if (!isDispatchable(item)) return null
  // A member starts their own employee: "Start", not the Dispatcher, which is not theirs and starts nothing of theirs.
  return viewer === "member" ? startRow(pending) : dispatcherRow(item, pending, now, zone)
}

const startRow = (pending: boolean): CardDispatchRow => (pending ? { disabled: true, label: "Start", reason: "Starting…" } : { disabled: false, label: "Start" })

function dispatcherRow(item: WorkItemCompactWire, pending: boolean, now: number, zone: string): CardDispatchRow {
  if (pending) return { disabled: true, reason: "Starting Dispatcher…" }
  if (item.status === "backlog" && item.scheduledDispatch) {
    return { disabled: false, label: "Dispatch now", reason: `Dispatches ${formatDispatch(item, item.scheduledDispatch.at, zone, new Date(now))}` }
  }
  if (item.status === "backlog" && item.startAt && startsLater(item.startAt, item.startDateOnly === true, zone, now)) {
    return { disabled: true, reason: `Starts ${formatTodoDate(item.startAt, item.startDateOnly === true, zone, now)}` }
  }
  return { disabled: false }
}
