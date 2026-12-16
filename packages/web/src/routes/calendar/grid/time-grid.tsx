import { Fragment, useLayoutEffect, useRef } from "react"
import { cn } from "@/lib/utils"
import { useCalendarUi } from "../calendar-store"
import { FULL_DAY, hasAllDay, openingTop, type DayModel } from "../model"
import { clock, zoned } from "../time"
import { DayColumn, type ColumnProps } from "./day-column"
import { DayHeader } from "./day-header"
import { Strip } from "./deadline-strip"
import type { ItemContext } from "./item-card"
import { AnyTimeLine } from "./preview-card"
import { useSlots } from "./slot-controller"

export interface TimeGridProps extends ItemContext {
  days: DayModel[]
  pxPerHour: number
  zone: string
  now: number
  /** Day names, load and the deadline strip over the columns: the tab's grid. The sidebar draws its own. */
  header?: boolean
  /** The height the hours area is given, as a class: it scrolls inside it, and what is above it stays. */
  hoursClassName?: string
  onDrop: ColumnProps["onDrop"]
}

const RowLabel = ({ children }: { children?: string }) => (
  <div className="px-1 py-1 text-right text-[11px] text-[var(--text-secondary)]">{children}</div>
)

/** A row of things that are not on the hours: deadlines, and what can happen at any time. */
function Row({ label, days, cell }: { label: string; days: DayModel[]; cell: (day: DayModel) => React.ReactNode }) {
  return (
    <Fragment>
      <RowLabel>{label}</RowLabel>
      {days.map((day) => <div key={day.day} className="flex min-w-0 flex-col gap-1 border-l border-[var(--separator)] px-0.5 py-1">{cell(day)}</div>)}
    </Fragment>
  )
}

function Hours({ pxPerHour }: Pick<TimeGridProps, "pxPerHour">) {
  const hours = (FULL_DAY.end - FULL_DAY.start) / 60
  return (
    <div className="relative" style={{ height: hours * pxPerHour }}>
      {Array.from({ length: hours }, (_, index) => (
        // 00:00 would sit above the first line, outside the area: the label of an hour sits on its line, and the first has none.
        index > 0 && (
          <span key={index} className="absolute right-1.5 -translate-y-1/2 text-[11px] tabular-nums text-[var(--text-secondary)]" style={{ top: index * pxPerHour }}>
            {clock(FULL_DAY.start + index * 60)}
          </span>
        )
      ))}
    </div>
  )
}

/**
 * Opens the hours where the day starts, once: with today shown, now a third of the way down; else half an hour before the
 * first of the working hours and the first item. After that nothing moves it, not new data and not stepping a week. A block
 * the rail asked to be shown is the one thing that does, and does it itself (`useFocused`).
 */
function useOpeningScroll(days: DayModel[], now: number, zone: string, pxPerHour: number) {
  const ref = useRef<HTMLDivElement>(null)
  const opened = useRef(false)
  const { focusBlock } = useCalendarUi()
  useLayoutEffect(() => {
    const area = ref.current
    if (opened.current || !area || days.length === 0) return
    opened.current = true
    if (focusBlock) return
    const { minute, third } = openingTop(days, zoned(now, zone).minute)
    const top = (minute / 60) * pxPerHour
    area.scrollTop = Math.max(0, third ? top - area.clientHeight / 3 : top)
  })
  return ref
}

/** The day and week grid, shared by the calendar tab, the sidebar's day and the phone's. */
export function TimeGrid(props: TimeGridProps) {
  const { days, header, data, owner, sheet, hoursClassName, pxPerHour, zone, now, onDrop } = props
  const scroller = useOpeningScroll(days, now, zone, pxPerHour)
  const { api, stop, editor } = useSlots({ days, zone, calendarZone: data.timeZone, now, owner, sheet, onDrop })
  const columns = `3rem repeat(${days.length}, minmax(0, 1fr))`
  return (
    <div className="flex min-w-0 flex-col" data-testid="time-grid">
      {/* The same gutter as the hours area has for its scrollbar, so the columns of the two line up. */}
      <div className="overflow-y-hidden [scrollbar-gutter:stable]">
        <div className="grid min-w-0" style={{ gridTemplateColumns: columns }} data-testid="time-grid-head">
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
        </div>
      </div>
      <div ref={scroller} data-testid="hours-scroll" className={cn("min-h-0 overflow-y-auto [scrollbar-gutter:stable]", hoursClassName)}>
        <div className="grid min-w-0" style={{ gridTemplateColumns: columns }}>
          <Hours pxPerHour={pxPerHour} />
          {days.map((day) => <DayColumn key={day.day} {...props} window={FULL_DAY} day={day} slots={api} />)}
        </div>
        {stop}
      </div>
      {editor}
    </div>
  )
}
