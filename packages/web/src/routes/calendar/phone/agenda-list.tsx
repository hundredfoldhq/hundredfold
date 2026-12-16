import { cn } from "@/lib/utils"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { ItemCard, type ItemContext } from "../grid/item-card"
import type { DayModel } from "../model"
import { clock, zoned } from "../time"
import { AnyTimeLine } from "../grid/preview-card"
import { agenda, type AgendaRow } from "./agenda"

/** The time it is, and a line from it unless it sits over an item's card. */
function NowMark({ minute, line = true }: { minute: number; line?: boolean }) {
  return (
    <>
      <span className="rounded-full border border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_15%,var(--bg))] px-1.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">{clock(minute)}</span>
      <span className="sr-only">Now</span>
      {line && <span aria-hidden className="h-0.5 flex-1 bg-[var(--danger)]" />}
    </>
  )
}

/** In the margin beside what is going on, as far down the card as the time is through it. The pill takes the place of
 *  the card's start time, and no line is drawn over the card; its own start stays on the card. */
function NowOver({ minute, start, end }: { minute: number; start: number; end: number }) {
  const through = ((minute - start) / (end - start)) * 100
  return (
    <div data-testid="now-line" className="pointer-events-none absolute left-0 z-10 flex -translate-y-1/2 items-center gap-2" style={{ top: `clamp(0.625rem, ${through}%, 100% - 0.625rem)` }}>
      <NowMark minute={minute} line={false} />
    </div>
  )
}

function Row({ row, ...context }: ItemContext & { row: AgendaRow }) {
  if (row.kind === "now") return <li data-testid="now-line" className="flex items-center gap-2"><NowMark minute={row.minute} /></li>
  const start = row.kind === "item" ? row.item.start : row.start
  const now = row.kind === "item" ? row.now : undefined
  return (
    <li className="relative flex min-w-0 gap-2">
      <span className={cn("w-11 flex-none pt-1 text-[11.5px] tabular-nums text-[var(--text-secondary)]", now !== undefined && "invisible")}>{clock(start)}</span>
      {row.kind === "item" && now !== undefined && <NowOver minute={now} start={row.item.start} end={row.item.end} />}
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
  const rows = agenda(day, day.isToday ? zoned(now, zone).minute : null)
  const listed = rows.some((row) => row.kind === "item") || day.anyTime.length > 0
  return (
    <div className="flex flex-col gap-1.5">
      {day.closed.length > 0 && day.timeOff.length === 0 && (
        <p className="text-[12px] text-[var(--text-secondary)]">
          Closed {day.closed.map(([from, to]) => `${clock(from)}–${clock(to)}`).join(", ")}
        </p>
      )}
      {day.anyTime.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label="Any time" data-testid={`any-time-${day.day}`}>
          {day.anyTime.map((preview) => <li key={`${preview.seriesId}-${preview.date}`}><AnyTimeLine preview={preview} owner={context.owner} sheet={context.sheet} /></li>)}
        </ul>
      )}
      <ul className="flex flex-col gap-1.5" data-testid={`agenda-${day.day}`}>
        {rows.map((row) => <Row key={row.key} {...context} row={row} />)}
      </ul>
      {!listed && <p className="py-2 text-center text-[12.5px] text-[var(--text-secondary)]">Nothing scheduled</p>}
    </div>
  )
}
