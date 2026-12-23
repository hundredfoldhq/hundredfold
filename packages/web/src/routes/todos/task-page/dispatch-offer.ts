import type { WorkItemDetailWire } from "@/lib/api"
import type { TodoDispatchWire } from "@/lib/session-tree-api"
import { agentOf } from "../assignee-circles"
import { NO_DISPATCH } from "../board/dispatch-row"

type Viewer = "operator" | "member"

/** A member's own employee is started from their own route, which the session tree they have none of cannot say: the Todo being at rest is the offer. */
function startsOwnEmployee(item: WorkItemDetailWire["workItem"], viewer: Viewer, canDispatch: boolean): boolean {
  return viewer === "member" && canDispatch && agentOf(item.assignee) !== null && !NO_DISPATCH.has(item.status)
}

/** Whether the Todo page offers Dispatch (a member's "Start"), for the properties rail and the button a folded page shows.
 *  `verdict` is the gateway's answer, so Dispatch is on offer only when it would start; `canDispatch` is the person's right to. */
export function dispatchOffer(detail: WorkItemDetailWire, verdict: TodoDispatchWire | undefined, viewer: Viewer, canDispatch: boolean) {
  const item = detail.workItem
  // Armed Todos exist only in the backlog: the gateway starts them at the time and disarms on any other move.
  const armed = item.status === "backlog" ? detail.scheduledDispatch ?? null : null
  const startsOwn = startsOwnEmployee(item, viewer, canDispatch)
  // An armed Todo still has a future start date, which the gateway refuses a plain Dispatch for; pressing it there means now.
  const offered = canDispatch && (!!verdict?.allowed || startsOwn || (!!armed && verdict?.code === "TODO_START_DATE_AHEAD"))
  return { armed, startsOwn, offered }
}

export function dispatchLabel(viewer: Viewer, pending: boolean | undefined, armed: boolean): string {
  if (viewer === "member") return pending ? "Starting…" : "Start"
  if (pending) return "Starting Dispatcher…"
  return armed ? "Dispatch now" : "Dispatch"
}
