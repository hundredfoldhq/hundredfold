import type { CalendarWire } from "@/lib/calendar-api"
import { boardProps } from "../board"
import { DateMark, dueSpoken } from "../day-strip"
import { DayOff } from "../grid/day-header"
import { offSpoken } from "../labels"
import { dayModel, isDayOff, monthBounds, monthGrid, unreadCalendar } from "../model"
import { monthCells, type MonthCell } from "./month-model"
import { WEEKDAYS } from "./month-view"
import { ReadFailed } from "../read-state"
import { addMonths, dayFull, dayLong, dayNumber, weekdayShort } from "../time"
import { useCalendarBetween, useCalendarSettings, useToday } from "../use-calendar"
import { useEmployeeNamer } from "../use-employee-namer"
import { useSeries } from "../use-series"
import { AgendaList } from "../agenda/agenda-list"
import { useSwipe } from "../phone/use-swipe"

const DOTS = 4

/** One dot for each thing on the calendar, in its board's colour. A deadline is the mark beside the date, and never a dot. */
function Dots({ cell }: { cell: MonthCell }) {
  return (
    <span className="cal-pm__d" aria-hidden>
      {cell.lines.filter((line) => line.kind !== "deadline").slice(0, DOTS).map((line) => (
        <span key={line.key} className="cal-dot" {...boardProps(line.board)} data-event={line.kind === "event" ? "" : undefined} />
      ))}
    </span>
  )
}

const nameOf = (cell: MonthCell): string => {
  const items = cell.lines.filter((line) => line.kind !== "deadline").length
  return [dayLong(cell.day), cell.isToday && "today", cell.off && offSpoken(cell.off), dueSpoken(cell.mark), items > 0 && "has items"].filter(Boolean).join(", ")
}

function Days({ cells, selected, bare, onSelect }: { cells: MonthCell[]; selected: string; bare: boolean; onSelect: (day: string) => void }) {
  const weeks = Array.from({ length: cells.length / 7 }, (_, index) => cells.slice(index * 7, index * 7 + 7))
  return (
    <div role="grid" aria-label="Month" aria-busy={bare} data-testid={bare ? "small-month-frame" : "small-month"} className="cal-pm">
      <div role="row" className="cal-pm__wd">{WEEKDAYS.map((day) => <div key={day} role="columnheader" aria-label={weekdayShort(day)}>{weekdayShort(day).charAt(0)}</div>)}</div>
      {weeks.map((week) => (
        <div key={week[0]!.day} role="row" className="cal-pm__g">
          {week.map((cell) => (
            <div key={cell.day} role="gridcell" className="grid" data-marked={cell.count > 0}>
              <button
                type="button" aria-pressed={cell.day === selected} aria-label={nameOf(cell)} data-in-month={cell.inMonth} data-today={cell.isToday ? "" : undefined}
                onClick={() => onSelect(cell.day)}
              >
                <b>{dayNumber(cell.day)}<DateMark mark={cell.mark} /></b>
                <Dots cell={cell} />
              </button>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

interface Props {
  owner: string | undefined
  selected: string
  onSelect: (day: string) => void
  /** A phone opens sheets; the sidebar opens beside what was chosen. */
  sheet: boolean
  /** Whether a block the tab was asked to show is this one's to bring into view. */
  focusable?: boolean
}

/** A small month, and the picked day's list under it (in the sidebar with the Agenda's rows, which wrap a title before it is cut), as a phone and the sidebar have it. A swipe across it steps a month. */
export function SmallMonth({ owner, selected, onSelect, sheet, focusable }: Props) {
  const { zone, now, today } = useToday()
  const grid = monthGrid(selected)
  const read = useCalendarBetween(owner, monthBounds(grid))
  const series = useSeries(owner).data ?? []
  const defaultScheduleId = useCalendarSettings(owner).data?.defaultScheduleId
  const nameOf = useEmployeeNamer()
  const swipe = useSwipe((by) => onSelect(addMonths(selected, by)))
  const data: CalendarWire = read.data ?? unreadCalendar(zone)
  const day = dayModel(data, selected, zone, today, defaultScheduleId)
  const cells = monthCells(data, grid, { zone, today, series, defaultScheduleId, nameOf })
  return (
    <>
      {read.isError && !read.data && <ReadFailed error={read.error} onRetry={() => void read.refetch()} />}
      <div {...swipe}><Days cells={cells} selected={selected} bare={!read.data} onSelect={onSelect} /></div>
      <div className={sheet ? "cal-pl" : "cal-pl cal-ag"} tabIndex={0} role="region" aria-label={dayFull(selected)}>
        <h2>{dayFull(selected)}{isDayOff(day) && <DayOff timeOff={day.timeOff} calendarZone={data.timeZone} owner={owner} sheet={sheet} />}</h2>
        {read.data && <AgendaList day={day} zone={zone} now={now} data={data} owner={owner} sheet={sheet} focusable={focusable} />}
      </div>
    </>
  )
}
