import { ItemCard, type ItemContext } from "../grid/item-card"
import { anyTimeOf } from "../grid/day-extras"
import { useEmployeeNamer } from "../use-employee-namer"
import { AnyTimeChip, DueChip } from "../grid/strip-chips"
import { dueOrder, type DayModel } from "../model"
import { clock, zoned } from "../time"
import { useSeries } from "../use-series"
import { agenda, type AgendaRow } from "./agenda"

/** Nothing is going on: the time it is, and a line from it. */
export const NowRow = ({ minute }: { minute: number }) => (
  <li data-testid="now-line" className="flex items-center gap-2 py-1">
    <span className="rounded bg-[var(--foreground)] px-[5px] py-px text-[11px] font-semibold tabular-nums text-[var(--background)]">{clock(minute)}</span>
    <span className="sr-only">Now</span>
    <span aria-hidden className="h-[1.5px] flex-1 bg-[var(--foreground)]" />
  </li>
)

/** One line of a day's list: the time it is, or an item. `length` is for a list that says how long each takes. */
export function Row({ row, length, ...context }: ItemContext & { row: AgendaRow; length?: (row: Extract<AgendaRow, { kind: "item" }>) => string | undefined }) {
  if (row.kind === "now") return <NowRow minute={row.minute} />
  // What is going on shows the time it is in the place of its start, which its name still says.
  // `relative` holds what a swipe uncovers behind the card (swipe-reveal.tsx).
  return <li className="relative" data-testid={row.now === undefined ? undefined : "now-line"}><ItemCard {...context} item={row.item} now={row.now === undefined ? undefined : clock(row.now)} trailing={length?.(row)} /></li>
}

/** A day as a phone lists it, under its month: what is due, what can happen at any time, then by time. */
export function AgendaList({ day, zone, now, ...context }: ItemContext & { day: DayModel; zone: string; now: number }) {
  const series = useSeries(context.owner).data ?? []
  const rows = agenda(day, day.isToday ? zoned(now, zone).minute : null)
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
