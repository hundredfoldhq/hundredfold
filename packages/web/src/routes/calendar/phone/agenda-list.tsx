import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { ItemCard, type ItemContext } from "../grid/item-card"
import type { DayModel } from "../model"
import { clock, zoned } from "../time"
import { agenda, type AgendaRow } from "./agenda"

function Row({ row, ...context }: ItemContext & { row: AgendaRow }) {
  if (row.kind === "now") {
    return (
      <li data-testid="now-line" className="flex items-center gap-2">
        <span className="rounded-full border border-[var(--danger)] bg-[var(--danger-soft)] px-1.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">{clock(row.minute)}</span>
        <span className="sr-only">Now</span>
        <span aria-hidden className="h-0.5 flex-1 bg-[var(--danger)]" />
      </li>
    )
  }
  const start = row.kind === "item" ? row.item.start : row.start
  return (
    <li className="flex min-w-0 gap-2">
      <span className="w-11 flex-none pt-1 text-[11.5px] tabular-nums text-[var(--text-secondary)]">{clock(start)}</span>
      {row.kind === "item" ? (
        <div className="min-h-11 min-w-0 flex-1">
          <ItemCard {...context} item={row.item} time className="min-h-11 justify-center py-1" />
        </div>
      ) : (
        <p className="flex min-w-0 flex-1 items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
          Free · {formatMinutes(row.minutes)}
          <span aria-hidden className="flex-1 border-t border-dashed border-[var(--separator)]" />
        </p>
      )}
    </li>
  )
}

export function AgendaList({ day, zone, now, ...context }: ItemContext & { day: DayModel; zone: string; now: number }) {
  const rows = agenda(day, context.data.schedules, day.isToday ? zoned(now, zone).minute : null)
  const listed = rows.some((row) => row.kind === "item")
  return (
    <div className="flex flex-col gap-1.5">
      {day.closed.length > 0 && day.timeOff.length === 0 && (
        <p className="text-[12px] text-[var(--text-secondary)]">
          Closed {day.closed.map(([from, to]) => `${clock(from)}–${clock(to)}`).join(", ")}
        </p>
      )}
      <ul className="flex flex-col gap-1.5" data-testid={`agenda-${day.day}`}>
        {rows.map((row) => <Row key={row.key} {...context} row={row} />)}
      </ul>
      {!listed && <p className="py-2 text-center text-[12.5px] text-[var(--text-secondary)]">Nothing scheduled</p>}
    </div>
  )
}
