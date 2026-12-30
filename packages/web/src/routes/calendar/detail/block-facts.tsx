import { Fragment } from "react"
import { useQuery } from "@tanstack/react-query"
import type { BlockWire, CalendarWire } from "@/lib/calendar-api"
import { AFTER_FACT, endNames, OUT_OF_ORDER, shouldFollow, skippedBecause } from "@/lib/orders"
import { preferredWords } from "@/lib/preferred-time"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { getTodoSchedule, type TodoScheduleWire } from "@/lib/todo-schedule-api"
import { useTodoPreview } from "@/lib/todo-preview"
import { useTimeZone } from "@/hooks/use-time-zone"
import { ToggleSwitch } from "@/routes/settings/shared"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { DEADLINE_STATE, when } from "../labels"
import { chunkOf } from "../model"
import { dueLabel } from "../time"
import { useOccurrences } from "../use-series"
import type { BlockActions } from "./use-block-actions"

export function useBlockSchedule(todoId: string) {
  return useQuery({ queryKey: ["work-item", todoId, "schedule", "calendar"], queryFn: () => getTodoSchedule(todoId), ...TODO_QUERY_FRESHNESS })
}

const estimateText = (view: TodoScheduleWire): string => {
  if (view.estimateMin === null) return ""
  const length = formatMinutes(view.estimateMin)
  // A suggested or default estimate reads as a guess until a person confirms it (FR-013).
  return view.estimateKind === "confirmed" ? length : `~${length}`
}

type Preview = NonNullable<ReturnType<typeof useTodoPreview>["data"]>["workItem"]

const chunkText = (view: TodoScheduleWire): string => {
  if (view.noChunks) return "Kept in one block"
  return view.minChunkMin === null ? "" : `In pieces of ${formatMinutes(view.minChunkMin)} or more`
}

function dueText(view: TodoScheduleWire, item: Preview | undefined, zone: string): string {
  if (!item?.dueAt) return ""
  const state = view.deadlineState && view.deadlineState !== "on_track" ? DEADLINE_STATE[view.deadlineState] : ""
  return [dueLabel(item.dueAt, item.dueDateOnly === true, zone), view.deadlineKind === "hard" && "Hard", state].filter(Boolean).join(" · ")
}

const progressText = (view: TodoScheduleWire): string =>
  (view.estimateMin ? `${formatMinutes(view.progressMin)} done · ${formatMinutes(view.remainingMin ?? 0)} left` : "")

type Row = [label: string, value: string]

/** What the placer works from, and where the Todo is: only what is known and is not what is usual. */
function todoRows(view: TodoScheduleWire, item: Preview | undefined, data: CalendarWire, zone: string): Row[] {
  const schedule = data.schedules.find((other) => other.id === view.scheduleId)?.name ?? ""
  return [
    ["Due", dueText(view, item, zone)], ["Preferred time", view.preferredTime ? preferredWords(view.preferredTime, view.preferredFlexMin) : ""], ["Estimate", estimateText(view)], ["Progress", progressText(view)], ["Pieces", chunkText(view)], ["Hours", schedule],
    ["Sub-Todo of", item?.parentId ?? ""],
  ]
}

const held = (block: BlockWire): string => (block.source === "fixed" ? " · Fixed time" : block.pinned ? " · Pinned" : "")

const Facts = ({ rows }: { rows: Row[] }) => (
  <dl className="cal-facts">{rows.filter(([, value]) => value).map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl>
)

/** What was read of the Todo behind a block, under the rows every block has. */
function TodoFacts({ todoId, data, rows }: { todoId: string; data: CalendarWire; rows: Row[] }) {
  const zone = useTimeZone()
  const view = useBlockSchedule(todoId).data
  const item = useTodoPreview(todoId).data?.workItem
  return (
    <>
      <Facts rows={[...rows, ...(view ? todoRows(view, item, data, zone) : [])]} />
      {view?.riskReason && view.deadlineState !== "on_track" && <p className="cal-said2">{view.riskReason}</p>}
    </>
  )
}

/** Which two of the calendar's out-of-order entries are this block's, as the later one or as the earlier. */
const brokenBy = (block: BlockWire, data: CalendarWire): string[] => data.atRisk.flatMap((item) => (
  item.kind === "out_of_order" && (item.todoId === block.todoId || item.earlier?.id === block.todoId)
    ? shouldFollow([item.todoId, item.title].filter(Boolean).join(" "), item.earlier) : []
))

/** That its order with another block is not kept, in words, and with which where the calendar says (FR-042). */
export function OutOfOrder({ block, data }: { block: BlockWire; data: CalendarWire }) {
  if (!block.outOfOrder) return null
  const said = brokenBy(block, data)
  return (
    <p className="text-[12.5px] text-[var(--text-primary)]" data-testid="block-out-of-order">
      <span className="font-semibold">{OUT_OF_ORDER}</span>{said.length > 0 && `: ${said.join(". ")}`}
    </p>
  )
}

/** What a skipped Todo was skipped for, where it was dropped with the one it must come after. */
export function DroppedFor({ todoId, owner }: { todoId: string; owner: string | undefined }) {
  const skippedFor = useOccurrences(owner).get(todoId)?.occurrence.skippedFor
  return skippedFor === undefined ? null : <p className="cal-said2">{skippedBecause(skippedFor)}</p>
}

/** When it is planned, which part of its Todo it is, and what it was planned from. */
export function BlockFacts({ block, data }: { block: BlockWire; data: CalendarWire }) {
  const zone = useTimeZone()
  const chunk = chunkOf(data.blocks, block)
  const rows: Row[] = [["Planned", `${when(block, zone)}${held(block)}`], ["Part", chunk ? `${chunk.index} of ${chunk.of}` : ""], [AFTER_FACT, block.after ? endNames(block.after) : ""]]
  return block.todoId ? <TodoFacts todoId={block.todoId} data={data} rows={rows} /> : <Facts rows={rows} />
}

/** Whether the scheduler places this Todo at all, last and apart from what is done to the one block. */
export function AutoSchedule({ todoId, actions }: { todoId: string; actions: BlockActions }) {
  const view = useBlockSchedule(todoId).data
  if (!view) return null
  return (
    <div className="flex min-h-8 items-center justify-between gap-2 border-t border-[var(--separator)] pt-2 text-[12px] text-[var(--text-secondary)] max-[700px]:min-h-11">
      <span>Auto-scheduled</span>
      <ToggleSwitch checked={view.autoSchedule} disabled={actions.pending} onChange={(on) => actions.setAuto(view, on)} ariaLabel="Auto-schedule this Todo" />
    </div>
  )
}
