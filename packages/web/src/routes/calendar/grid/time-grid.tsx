import { Fragment } from "react"
import { hasAllDay, splitByWindow, type CalendarItem, type DayModel, type GridWindow } from "../model"
import { clock } from "../time"
import { DayColumn, type ColumnProps } from "./day-column"
import { DayHeader } from "./day-header"
import { Strip } from "./deadline-strip"
import { ItemCard, type ItemContext } from "./item-card"
import { AnyTimeLine } from "./preview-card"

export interface TimeGridProps extends ItemContext {
  days: DayModel[]
  window: GridWindow
  pxPerHour: number
  zone: string
  now: number
  /** Day names, load and the deadline strip over the columns: the tab's grid. The sidebar draws its own. */
  header?: boolean
  onDrop: ColumnProps["onDrop"]
}

const RowLabel = ({ children }: { children?: string }) => (
  <div className="px-1 py-1 text-right text-[11px] text-[var(--text-secondary)]">{children}</div>
)

/** A row of things that are not on the hours: deadlines, and what falls before or after them. */
function Row({ label, days, cell }: { label: string; days: DayModel[]; cell: (day: DayModel) => React.ReactNode }) {
  return (
    <Fragment>
      <RowLabel>{label}</RowLabel>
      {days.map((day) => <div key={day.day} className="flex min-w-0 flex-col gap-1 border-l border-[var(--separator)] px-0.5 py-1">{cell(day)}</div>)}
    </Fragment>
  )
}

function Chips({ items, day, ...context }: ItemContext & { items: CalendarItem[]; day: string }) {
  return items.map((item) => (
    <div key={item.key} data-day={day}>
      <ItemCard {...context} item={item} time compact={false} />
    </div>
  ))
}

function Hours({ window, pxPerHour }: Pick<TimeGridProps, "window" | "pxPerHour">) {
  const hours = (window.end - window.start) / 60
  return (
    <div className="relative" style={{ height: hours * pxPerHour }}>
      {Array.from({ length: hours }, (_, index) => (
        <span key={index} className="absolute right-1.5 text-[11px] tabular-nums text-[var(--text-secondary)]" style={{ top: index * pxPerHour }}>
          {clock(window.start + index * 60)}
        </span>
      ))}
    </div>
  )
}

/** The day and week grid, shared by the calendar tab and the sidebar's day. */
export function TimeGrid(props: TimeGridProps) {
  const { days, window, header, data, owner, sheet } = props
  const split = new Map(days.map((day) => [day.day, splitByWindow(day.items, window)]))
  const outside = (side: "early" | "late") => days.some((day) => split.get(day.day)![side].length > 0)
  const chips = (side: "early" | "late") => (day: DayModel) =>
    <Chips data={data} owner={owner} sheet={sheet} focusable={props.focusable} items={split.get(day.day)![side]} day={day.day} />
  return (
    <div className="grid min-w-0" style={{ gridTemplateColumns: `3rem repeat(${days.length}, minmax(0, 1fr))` }} data-testid="time-grid">
      {header && (
        <>
          <div />
          {days.map((day) => <DayHeader key={day.day} day={day} owner={owner} sheet={sheet} />)}
          {days.some((day) => day.deadlines.length > 0 || hasAllDay(day)) && (
            <Row label="Due" days={days} cell={(day) => <Strip day={day} calendarZone={data.timeZone} owner={owner} sheet={sheet} />} />
          )}
        </>
      )}
      {days.some((day) => day.anyTime.length > 0) && (
        // What can happen at any time: not a deadline, so not under Due, and no hour.
        <Row label="Any time" days={days} cell={(day) => day.anyTime.map((preview) => <AnyTimeLine key={`${preview.seriesId}-${preview.date}`} preview={preview} owner={owner} sheet={sheet} />)} />
      )}
      {outside("early") && <Row label="Early" days={days} cell={chips("early")} />}
      <Hours window={window} pxPerHour={props.pxPerHour} />
      {days.map((day) => <DayColumn key={day.day} {...props} day={day} />)}
      {outside("late") && <Row label="Late" days={days} cell={chips("late")} />}
    </div>
  )
}
