import type { WorkItemDetailWire } from "@/lib/api"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { LateSkeleton } from "../late-skeleton"
import { RailRow } from "../rail-rows"
import { useIsTaskMobile } from "../use-task-mobile"
import { FieldGrid, FieldText } from "./field-row"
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
  const stacked = !useIsTaskMobile()
  const short = scheduleFields(UNSET, undefined, Boolean(workItem.dueAt)).map((field) => field.label)
  const row = (label: string, index: number, cell: boolean) => (
    <RailRow key={label} quiet cell={cell}>
      <FieldText label={label} stacked={cell}>
        <LateSkeleton className={cell ? "my-[3px] h-3" : "h-3"} style={{ width: WIDTHS[index % WIDTHS.length] }} />
      </FieldText>
    </RailRow>
  )
  const closed = workItem.status === "done" || workItem.status === "cancelled"
  return (
    <div data-testid="rail-schedule-pending" aria-hidden>
      <FieldGrid stacked={stacked}>{short.map((label, index) => row(label, index, stacked))}</FieldGrid>
      {["Fixed time", "Preferred time", "Auto-schedule"].map((label, index) => row(label, short.length + index, false))}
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
