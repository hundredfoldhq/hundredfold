import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { ItemCard, type ItemContext } from "../grid/item-card"
import { anyTimeOf } from "../grid/day-extras"
import { useEmployeeNamer } from "../use-employee-namer"
import { AnyTimeChip, DueChip } from "../grid/strip-chips"
import { dueOrder, type DayModel } from "../model"
import { clock, zoned } from "../time"
import { useSeries } from "../use-series"
import { agenda, type AgendaRow } from "./agenda"

/** Nothing is going on: the time it is, and a line from it. */
const NowRow = ({ minute }: { minute: number }) => (
  <li data-testid="now-line" className="flex items-center gap-2 py-1">
    <span className="rounded bg-[var(--foreground)] px-[5px] py-px text-[11px] font-semibold tabular-nums text-[var(--background)]">{clock(minute)}</span>
    <span className="sr-only">Now</span>
    <span aria-hidden className="h-[1.5px] flex-1 bg-[var(--foreground)]" />
  </li>
)

function Row({ row, ...context }: ItemContext & { row: AgendaRow }) {
  if (row.kind === "now") return <NowRow minute={row.minute} />
  if (row.kind === "free") return <li className="flex gap-2.5 py-0.5 text-[12px] tabular-nums text-[var(--text-secondary)]"><span className="w-11 flex-none">{clock(row.start)}</span>Free · {formatMinutes(row.minutes)}</li>
  // What is going on shows the time it is in the place of its start, which its name still says.
  return <li data-testid={row.now === undefined ? undefined : "now-line"}><ItemCard {...context} item={row.item} now={row.now === undefined ? undefined : clock(row.now)} /></li>
}

/** A day as a phone lists it, in its week and under its month: what is due, what can happen at any time, then by time. */
export function AgendaList({ day, zone, now, free, ...context }: ItemContext & { day: DayModel; zone: string; now: number; /** The stretches of working time nothing covers are said too. */ free?: boolean }) {
  const series = useSeries(context.owner).data ?? []
  const rows = agenda(day, day.isToday ? zoned(now, zone).minute : null).filter((row) => free || row.kind !== "free")
  const any = anyTimeOf(day, context.data, series, useEmployeeNamer())
  const empty = !rows.some((row) => row.kind === "item") && any.length === 0 && day.deadlines.length === 0
  return (
    <>
      {dueOrder(day.deadlines).map((deadline) => <DueChip key={deadline.todoId} deadline={deadline} data={context.data} roomy />)}
      {any.length > 0 && (
        <ul className="flex flex-col" aria-label="Any time" data-testid={`any-time-${day.day}`}>
          {any.map((entry) => <li key={entry.key}><AnyTimeChip entry={entry} data={context.data} owner={context.owner} sheet={context.sheet} row /></li>)}
        </ul>
      )}
      <ul className="flex flex-col" data-testid={`agenda-${day.day}`}>{rows.map((row) => <Row key={row.key} {...context} row={row} />)}</ul>
      {empty && <p className="py-1 text-[13px] text-[var(--text-secondary)]">Nothing planned</p>}
    </>
  )
}
