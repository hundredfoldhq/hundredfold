import { Flag, TriangleAlert } from "@/components/ui/icon"
import { boardProps } from "../board"
import { dueSpoken } from "../day-strip"
import { offSpoken } from "../labels"
import { dayLong, dayNumber, monthLabel, weekdayShort } from "../time"
import type { MonthCell, MonthLine } from "./month-model"

export const WEEKDAYS = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-10", "2026-01-11"] as const

/** One line of a day: a deadline as it is over the hours, work in its board's colour, or an event with its time. */
function Line({ line }: { line: MonthLine }) {
  const common = { "aria-label": line.label, title: line.label, "data-testid": `month-line-${line.kind}` }
  if (line.kind === "deadline") {
    const late = line.tone === "late"
    return <li {...common} className="cal-due" data-late={late ? "" : undefined}>{late ? <TriangleAlert size={12} aria-hidden /> : <Flag size={12} aria-hidden />}<span>{line.title}</span></li>
  }
  return <li {...common} className="cal-ml" data-tone={line.tone} {...boardProps(line.board)}>{line.time && <i>{line.time}</i>}{line.flag && <b className="cal-flag">{line.flag}</b>}<span>{line.title}</span></li>
}

/** What the date of a cell says the day holds. */
const cellName = (cell: MonthCell): string =>
  [dayLong(cell.day), cell.isToday && "today", cell.off && offSpoken(cell.off), dueSpoken(cell.mark), cell.count > 0 && `${cell.count} ${cell.count === 1 ? "item" : "items"}`].filter(Boolean).join(", ")

function Cell({ cell, onOpen }: { cell: MonthCell; onOpen: (day: string) => void }) {
  return (
    // A press anywhere on the day opens it; its date is the button that does, for a keyboard and a screen reader.
    <div role="gridcell" data-testid={`month-cell-${cell.day}`} data-in-month={cell.inMonth} data-today={cell.isToday ? "" : undefined} data-off={cell.off ? "" : undefined} className="cal-mc" onClick={() => onOpen(cell.day)}>
      <div className="cal-mc__h">
        <button type="button" aria-label={cellName(cell)} className="cal-mc__n">{dayNumber(cell.day)}</button>
        {cell.off && <span className="cal-mc__off">{cell.off}</span>}
        {cell.more > 0 && <button type="button" aria-label={`${cell.more} more, ${dayLong(cell.day)}`} className="cal-mc__more">{cell.more} more</button>}
      </div>
      {cell.shown.length > 0 && <ul className="flex min-w-0 flex-col gap-0.5">{cell.shown.map((line) => <Line key={line.key} line={line} />)}</ul>}
    </div>
  )
}

/** The month as a grid of days, Monday first: every day of the weeks that hold it, with as many lines in each as there is room for. */
export function MonthView({ month, cells, onOpen, gridRef, bare = false }: {
  month: string
  cells: MonthCell[]
  onOpen: (day: string) => void
  gridRef?: React.Ref<HTMLDivElement>
  /** The month has not been read yet: its days are drawn, and what they hold is to come. */
  bare?: boolean
}) {
  const weeks = Array.from({ length: cells.length / 7 }, (_, index) => cells.slice(index * 7, index * 7 + 7))
  return (
    <div role="grid" aria-label={monthLabel(month)} aria-busy={bare} data-testid={bare ? "month-frame" : "month-grid"} className="cal-month">
      <div role="row" className="cal-month__wd">
        {WEEKDAYS.map((day) => <div key={day} role="columnheader">{weekdayShort(day)}</div>)}
      </div>
      <div ref={gridRef} role="rowgroup" className="cal-month__g">
        {weeks.map((week) => (
          <div key={week[0]!.day} role="row" className="cal-month__w">{week.map((cell) => <Cell key={cell.day} cell={cell} onOpen={onOpen} />)}</div>
        ))}
      </div>
    </div>
  )
}
