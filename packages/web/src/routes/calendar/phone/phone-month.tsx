import { Button } from "@/components/ui/button"
import { ChevronLeft, ChevronRight, TriangleAlert } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import { setCalendarUi } from "../calendar-store"
import { monthBounds, monthGrid, dayModel } from "../model"
import { monthCells } from "../month/month-model"
import { ReadState } from "../read-state"
import { addMonths, dayLong, dayNumber, weekdayShort } from "../time"
import { useCalendarBetween, useCalendarSettings, useToday } from "../use-calendar"
import { useSeries } from "../use-series"
import { AgendaList } from "./agenda-list"

const WEEKDAYS = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-10", "2026-01-11"] as const

/** A small month: a mark on every day that holds something, and the picked day's list under it. */
export function PhoneMonth({ owner, selected }: { owner: string | undefined; selected: string }) {
  const { zone, now, today } = useToday()
  const grid = monthGrid(selected)
  const read = useCalendarBetween(owner, monthBounds(grid))
  const series = useSeries(owner).data
  const defaultSchedule = useCalendarSettings(owner).data?.defaultScheduleId
  const data = read.data
  if (!data) return <ReadState failed={read.isError} error={read.error} onRetry={() => void read.refetch()} />
  const cells = monthCells(data, grid, { zone, today, series: series ?? [], defaultScheduleId: defaultSchedule })
  const picked = dayModel(data, selected, zone, today, defaultSchedule)
  return (
    <>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon" aria-label="Previous month" onClick={() => setCalendarUi({ anchor: addMonths(selected, -1) })} className="!size-11"><ChevronLeft aria-hidden /></Button>
        <Button variant="ghost" disabled={selected === today} onClick={() => setCalendarUi({ anchor: undefined })} className="!h-11">Today</Button>
        <Button variant="ghost" size="icon" aria-label="Next month" onClick={() => setCalendarUi({ anchor: addMonths(selected, 1) })} className="!size-11"><ChevronRight aria-hidden /></Button>
      </div>
      <div role="grid" aria-label="Month" data-testid="phone-month" className="grid grid-cols-7 gap-y-1">
        {WEEKDAYS.map((day) => <div key={day} role="columnheader" className="text-center text-[11px] font-semibold text-[var(--text-secondary)]">{weekdayShort(day)}</div>)}
        {cells.map((cell) => {
          const on = cell.day === selected
          return (
            <button
              key={cell.day}
              type="button"
              role="gridcell"
              aria-pressed={on}
              aria-label={[dayLong(cell.day), cell.isToday && "today", cell.late && "a deadline will be missed", cell.count > 0 && "has items"].filter(Boolean).join(", ")}
              data-marked={cell.count > 0}
              onClick={() => setCalendarUi({ anchor: cell.day })}
              className={cn(
                "focus-outline flex min-h-11 min-w-0 flex-col items-center justify-center rounded-[var(--radius-lg)] text-[15px] font-semibold tabular-nums outline-none",
                on ? "bg-[var(--accent)] text-[var(--accent-foreground)]" : cell.inMonth ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]",
                !on && cell.isToday && "bg-[var(--fill-tertiary)]",
              )}
            >
              <span className="inline-flex items-center gap-0.5">{dayNumber(cell.day)}{cell.late && <TriangleAlert size={11} aria-hidden />}</span>
              {/* A mark on a day that holds something; never a deadline's, which is the triangle. */}
              <span aria-hidden className={cn("size-1.5 rounded-full", cell.count > 0 ? "bg-current" : "bg-transparent")} />
            </button>
          )
        })}
      </div>
      <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">{dayLong(selected)}</h2>
      <AgendaList day={picked} zone={zone} now={now} data={data} owner={owner} sheet focusable />
    </>
  )
}
