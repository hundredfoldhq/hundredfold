import "../calendar.css"
import { FULL_DAY, HOUR_GUTTER_PX, PHONE_GUTTER_PX, type DayModel } from "../model"
import { DayColumn, type ColumnProps } from "./day-column"
import { DayHeader } from "./day-header"
import { HourNames, hoursStyle } from "./hours-frame"
import type { ItemContext } from "./item-card"
import { useSlots } from "./slot-controller"
import { PhoneStrips, Strips } from "./strips"
import { useHoursScroll, useKeepsPlace } from "./use-hours-scroll"

export interface TimeGridProps extends ItemContext {
  days: DayModel[]
  pxPerHour: number
  zone: string
  now: number
  /** Day names and what is left of each over the columns: the tab's grid. The sidebar and the phone draw their own. */
  header?: boolean
  /** The calendar has not been read yet: its hours and the time are drawn, and nothing is made on them. */
  bare?: boolean
  onDrop: ColumnProps["onDrop"]
  /** A phone's two rows open the whole list of what is due. */
  onOpenDue?: () => void
}

/** The day and week grid, shared by the calendar tab, the sidebar's day and the phone's. It fills the height it is given, and
 *  its hours scroll in an area of their own under the day names, Due and Any time. */
export function TimeGrid(props: TimeGridProps) {
  const { days, header, data, owner, sheet, pxPerHour, zone, now, onDrop, onOpenDue, bare = false } = props
  const scroller = useHoursScroll({ days, now, zone, pxPerHour, bare })
  const keepsPlace = useKeepsPlace(bare)
  const { api, stop } = useSlots({ days, zone, calendarZone: data.timeZone, now, owner, sheet, onDrop, off: bare })
  const gutter = sheet ? PHONE_GUTTER_PX : HOUR_GUTTER_PX
  const columns = `${gutter}px repeat(${days.length}, minmax(0, 1fr))`
  const alone = days.length === 1
  return (
    <div className="cal-grid" aria-busy={bare} data-testid={bare ? "time-frame" : "time-grid"}>
      <div className="flex-none" data-testid="time-grid-head">
        {header && (
          <div className="cal-heads" style={{ gridTemplateColumns: columns }}>
            <span />
            {days.map((day) => <DayHeader key={day.day} day={day} owner={owner} sheet={sheet} />)}
          </div>
        )}
        {!bare && (onOpenDue
          ? <PhoneStrips day={days[0]!} data={data} owner={owner} columns={columns} onOpen={onOpenDue} />
          : <Strips key={days[0]!.day} days={days} data={data} owner={owner} columns={columns} alone={alone} />)}
      </div>
      <div ref={scroller} data-testid={bare ? "hours-frame" : "hours-scroll"} data-cal-hours="" data-scrollable={keepsPlace} className="cal-scroll" role="region" aria-label="Hours, midnight to midnight" tabIndex={bare ? 0 : undefined}>
        <div className="cal-hours" style={hoursStyle(columns, pxPerHour, gutter)}>
          <HourNames now={now} zone={zone} today={days.some((day) => day.isToday)} />
          {days.map((day) => <DayColumn key={day.day} {...props} window={FULL_DAY} day={day} slots={api} alone={alone} />)}
        </div>
        {stop}
      </div>
    </div>
  )
}
