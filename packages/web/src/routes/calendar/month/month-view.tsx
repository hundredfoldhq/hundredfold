import { cn } from "@/lib/utils"
import { TriangleAlert } from "@/components/ui/icon"
import { TONE_CLASS } from "../grid/card-text"
import { dayLong, dayNumber, monthLabel, weekdayShort } from "../time"
import type { MonthCell, MonthLine } from "./month-model"

const WEEKDAYS = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-10", "2026-01-11"] as const

const LINE_TONE: Record<string, string> = {
  deadline: "bg-[var(--fill-tertiary)] border-[var(--separator)]",
  late: "bg-[var(--danger-soft)] border-[color-mix(in_oklab,var(--danger)_40%,transparent)]",
  off: "bg-transparent border-transparent text-[var(--text-secondary)]",
}

function Line({ line }: { line: MonthLine }) {
  const Icon = line.icon
  const tone = LINE_TONE[line.tone] ?? TONE_CLASS[line.tone as keyof typeof TONE_CLASS]
  return (
    <li
      aria-label={line.label}
      data-testid={`month-line-${line.kind}`}
      className={cn("flex min-w-0 items-center gap-1 rounded-[var(--radius-sm)] border px-1 text-[11px] leading-[18px] text-[var(--text-primary)]", tone)}
    >
      <Icon size={11} aria-hidden className="flex-none text-[var(--text-secondary)]" />
      {line.time && <span className="flex-none tabular-nums text-[var(--text-secondary)]">{line.time}</span>}
      <span className="truncate">{line.title}</span>
    </li>
  )
}

/** The date of a cell, which opens that day, and says in its name what the day holds. */
function DateButton({ cell, onOpen }: { cell: MonthCell; onOpen: (day: string) => void }) {
  const name = [dayLong(cell.day), cell.isToday && "today", cell.late && "a deadline will be missed", cell.count > 0 && `${cell.count} ${cell.count === 1 ? "item" : "items"}`].filter(Boolean).join(", ")
  const tone = cell.isToday ? "bg-[var(--accent)] text-[var(--accent-foreground)]" : cell.inMonth ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
  return (
    <button
      type="button"
      aria-label={name}
      onClick={() => onOpen(cell.day)}
      className={cn("focus-outline inline-flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-full px-1 text-[12px] font-semibold tabular-nums outline-none", tone)}
    >
      {dayNumber(cell.day)}
      {cell.late && <TriangleAlert size={11} aria-hidden />}
    </button>
  )
}

function Cell({ cell, onOpen }: { cell: MonthCell; onOpen: (day: string) => void }) {
  return (
    <div role="gridcell" data-testid={`month-cell-${cell.day}`} data-in-month={cell.inMonth} className={cn("flex min-h-[7.5rem] min-w-0 flex-col gap-0.5 border-l border-t border-[var(--separator)] p-1", !cell.inMonth && "bg-[var(--fill-quaternary)]")}>
      <div className="flex items-center justify-between gap-1"><DateButton cell={cell} onOpen={onOpen} /></div>
      {cell.shown.length > 0 && <ul className="flex min-w-0 flex-col gap-0.5">{cell.shown.map((line) => <Line key={line.key} line={line} />)}</ul>}
      {cell.more > 0 && (
        <button
          type="button"
          onClick={() => onOpen(cell.day)}
          aria-label={`${cell.more} more, ${dayLong(cell.day)}`}
          className="focus-outline w-fit rounded-[var(--radius-sm)] px-1 text-left text-[11px] font-semibold text-[var(--text-secondary)] outline-none hover:text-[var(--text-primary)]"
        >
          {cell.more} more
        </button>
      )}
    </div>
  )
}

/** The month as a grid of days, Monday first: every day of the weeks that hold it, with a few lines in each. */
export function MonthView({ month, cells, onOpen }: { month: string; cells: MonthCell[]; onOpen: (day: string) => void }) {
  const weeks = Array.from({ length: cells.length / 7 }, (_, index) => cells.slice(index * 7, index * 7 + 7))
  return (
    <div role="grid" aria-label={monthLabel(month)} data-testid="month-grid" className="min-w-0 border-b border-r border-[var(--separator)]">
      <div role="row" className="grid grid-cols-7">
        {WEEKDAYS.map((day) => <div key={day} role="columnheader" className="px-1.5 py-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">{weekdayShort(day)}</div>)}
      </div>
      {weeks.map((week) => (
        <div key={week[0]!.day} role="row" className="grid grid-cols-7">
          {week.map((cell) => <Cell key={cell.day} cell={cell} onOpen={onOpen} />)}
        </div>
      ))}
    </div>
  )
}
