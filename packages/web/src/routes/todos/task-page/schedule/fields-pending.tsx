import type { WorkItemDetailWire } from "@/lib/api"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { LateSkeleton } from "../late-skeleton"
import { RailRow } from "../rail-rows"
import { scheduleFields } from "./fields"

/* The Schedule group's rows while their values are on the way. What each row is called is known before its value is, so the names
 * are drawn with the Todo, at the places they keep, and only the values wait; the rest of the rail does not move when they come. */

/** Only its labels are read: the fields a Todo has before anyone sets one. */
const UNSET: TodoScheduleWire = {
  todoId: "", owner: "@operator", estimateMin: null, estimateKind: null, progressMin: 0, remainingMin: null, autoSchedule: false,
  minChunkMin: null, noChunks: false, dailyCapMin: null, scheduleId: null, deadlineKind: "soft", fixedStart: null, fixedDurationMin: null, version: 0,
}

/** As wide as a usual value, and not all of one width. */
const WIDTHS = [64, 76, 52, 48, 52, 40]

export function FieldsPending({ detail: { workItem } }: { detail: WorkItemDetailWire }) {
  const labels = [...scheduleFields(UNSET, undefined, Boolean(workItem.dueAt)).map((field) => field.label), "Fixed time", "Preferred time", "Auto-schedule"]
  const closed = workItem.status === "done" || workItem.status === "cancelled"
  return (
    <div data-testid="rail-schedule-pending" aria-hidden>
      {labels.map((label, index) => (
        <RailRow key={label} quiet>
          <span className="flex min-w-0 flex-1 items-center justify-between gap-2 max-[700px]:min-h-11">
            <span className="flex-none font-normal text-[var(--text-tertiary)]">{label}</span>
            <LateSkeleton className="h-3" style={{ width: WIDTHS[index % WIDTHS.length] }} />
          </span>
        </RailRow>
      ))}
      {/* An open Todo says whether it is on the calendar; a closed one says nothing of it. */}
      {!closed && (
        <div className="my-3 flex flex-col gap-2">
          <h4 className="text-[13px] font-semibold text-[var(--text-primary)]">Planned</h4>
          <LateSkeleton className="h-[30px] w-full rounded-[6px]" />
        </div>
      )}
    </div>
  )
}
