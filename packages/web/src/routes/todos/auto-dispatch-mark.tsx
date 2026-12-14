import { Pause } from "@/components/ui/icon"
import type { WorkItemCompactWire } from "@/lib/api"

/* Whether a Todo is started by the board walk, as the Todo list shows it.
 *
 * Quiet by default: a Todo the walk may start (the default, `autoStart`
 * unset or true) draws nothing, and only the exception, "off", is marked. The
 * mark is hidden for the Todos the walk would never start anyway (done,
 * cancelled, in review), where it would only be noise. */

/** The statuses the board walk may start or restart a Todo from. */
const WALK_STATUSES = new Set<WorkItemCompactWire["status"]>(["backlog", "executing", "blocked"])

/** Whether the auto-dispatch setting means anything for this Todo right now. */
export function autoDispatchApplies(item: Pick<WorkItemCompactWire, "status">): boolean {
  return WALK_STATUSES.has(item.status)
}

/** `autoStart: false` is the only state that is not the default. An older gateway omits the field, which reads as on. */
export function autoDispatchOff(item: Pick<WorkItemCompactWire, "autoStart">): boolean {
  return item.autoStart === false
}

export const AUTO_DISPATCH_OFF_HINT = "Auto-dispatch off: the board walk never starts this Todo"

export function AutoDispatchOffMark({ item }: { item: Pick<WorkItemCompactWire, "id" | "status" | "autoStart"> }) {
  if (!autoDispatchApplies(item) || !autoDispatchOff(item)) return null
  return (
    <span
      role="img"
      aria-label={AUTO_DISPATCH_OFF_HINT}
      title={AUTO_DISPATCH_OFF_HINT}
      data-testid={`auto-dispatch-off-${item.id}`}
      className="grid size-5 flex-none place-items-center rounded-full bg-[var(--fill-tertiary)] text-[var(--text-secondary)]"
    >
      <Pause size={11} aria-hidden filled />
    </span>
  )
}
