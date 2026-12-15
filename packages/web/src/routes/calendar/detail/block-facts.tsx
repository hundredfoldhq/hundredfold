import { useQuery } from "@tanstack/react-query"
import type { CalendarWire } from "@/lib/calendar-api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { getTodoSchedule, type TodoScheduleWire } from "@/lib/todo-schedule-api"
import { useTodoPreview } from "@/lib/todo-preview"
import { useTimeZone } from "@/hooks/use-time-zone"
import { ToggleSwitch } from "@/routes/settings/shared"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { dueLabel } from "../time"
import type { BlockActions } from "./use-block-actions"

export function useBlockSchedule(todoId: string) {
  return useQuery({ queryKey: ["work-item", todoId, "schedule", "calendar"], queryFn: () => getTodoSchedule(todoId), ...TODO_QUERY_FRESHNESS })
}

const estimateText = (view: TodoScheduleWire): string => {
  if (view.estimateMin === null) return "None"
  const length = formatMinutes(view.estimateMin)
  // A suggested or default estimate reads as a guess until a person confirms it (FR-013).
  return view.estimateKind === "confirmed" ? length : `~${length}`
}

function Progress({ view }: { view: TodoScheduleWire }) {
  if (!view.estimateMin) return null
  const percent = Math.min(100, Math.round((view.progressMin / view.estimateMin) * 100))
  return (
    <div>
      <div className="flex justify-between text-[11.5px] text-[var(--text-secondary)]">
        <span>Progress</span>
        <span className="tabular-nums">{formatMinutes(view.progressMin)} done · {formatMinutes(view.remainingMin ?? 0)} left</span>
      </div>
      <span role="meter" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-1 block h-1.5 overflow-hidden rounded-full bg-[var(--fill-secondary)]">
        <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${percent}%` }} />
      </span>
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-[var(--text-secondary)]">{label}</dt>
      <dd className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">{value}</dd>
    </div>
  )
}

type Preview = NonNullable<ReturnType<typeof useTodoPreview>["data"]>["workItem"]

const chunkText = (view: TodoScheduleWire): string => {
  if (view.noChunks) return "No chunks"
  return view.minChunkMin === null ? "Default" : formatMinutes(view.minChunkMin)
}

function dueText(view: TodoScheduleWire, item: Preview | undefined, zone: string): string {
  if (!item?.dueAt) return "None"
  return `${dueLabel(item.dueAt, item.dueDateOnly === true, zone)}${view.deadlineKind === "hard" ? " · Hard" : ""}`
}

/** The Todo behind a block: where it is in a tree, what is left, and what the placer works from. */
export function BlockFacts({ todoId, data, actions }: { todoId: string; data: CalendarWire; actions: BlockActions }) {
  const zone = useTimeZone()
  const view = useBlockSchedule(todoId).data
  const item = useTodoPreview(todoId).data?.workItem
  if (!view) return null
  const schedule = data.schedules.find((other) => other.id === view.scheduleId)?.name ?? "Default"
  return (
    <div className="flex flex-col gap-2">
      {item?.parentId && <p className="text-[12px] text-[var(--text-secondary)]">Sub-task of {item.parentId}</p>}
      <Progress view={view} />
      <dl className="grid grid-cols-2 gap-2 rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] p-2.5">
        <Fact label="Estimate" value={estimateText(view)} />
        <Fact label="Min chunk" value={chunkText(view)} />
        <Fact label="Deadline" value={dueText(view, item, zone)} />
        <Fact label="Schedule" value={schedule} />
      </dl>
      <div className="flex min-h-9 items-center justify-between gap-2 text-[12.5px]">
        <span className="text-[var(--text-primary)]">Auto-scheduled</span>
        <ToggleSwitch checked={view.autoSchedule} disabled={actions.pending} onChange={(on) => actions.setAuto(view, on)} ariaLabel="Auto-schedule this Todo" />
      </div>
      {view.riskReason && view.deadlineState !== "on_track" && <p className="text-[12px] text-[var(--text-primary)]">{view.riskReason}</p>}
    </div>
  )
}
