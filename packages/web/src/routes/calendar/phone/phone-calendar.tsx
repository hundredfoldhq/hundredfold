import { useContext, useState } from "react"
import { UnderStripContext } from "@/components/shell/tabs/under-strip"
import type { CalendarWire } from "@/lib/calendar-api"
import "../calendar.css"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { DayStrip } from "../day-strip"
import { EditorHost } from "../editors/editor-host"
import { TimeGrid } from "../grid/time-grid"
import { useDrop } from "../grid/use-drop"
import { ListBar } from "../lists/lists"
import { FocusedSeries } from "../lists/repeating-list"
import { SmallMonth } from "../month/small-month"
import { dayModel, stripDay, unreadCalendar, weekOf, type DayModel } from "../model"
import { ReadFailed } from "../read-state"
import { addDays } from "../time"
import { useCalendar, useCalendarOwner, useCalendarSettings, useToday } from "../use-calendar"
import type { NarrowView } from "../view-switch"
import { TabAgenda } from "../agenda/agenda-view"
import { DueSheet } from "./due-sheet"
import { PhoneTop } from "./phone-top"
import { useSlideSwipe } from "./use-slide-swipe"
import { useSwipe } from "./use-swipe"
import { InlineMessage } from "@/components/ui/inline-message"

/** An hour of the phone's day is this tall: a quarter of an hour is 24px, the least a block is drawn (WCAG 2.5.8), and a short block's touch area reaches up to 44px. */
const PX_PER_HOUR = 96

interface HomeProps {
  data: CalendarWire
  owner: string | undefined
  week: DayModel[]
  day: DayModel
  bare: boolean
  onDrop: ReturnType<typeof useDrop>["drop"]
}

const select = (day: string) => setCalendarUi({ anchor: day })

/** The day: the same grid as the desktop's. A swipe across the row of days steps a week, and across the hours a day, which slides in the way the finger went. */
function DayHome({ data, owner, week, day, bare, onDrop }: HomeProps) {
  const { zone, now } = useToday()
  const [due, setDue] = useState(false)
  const weeks = useSwipe((by) => select(addDays(day.day, 7 * by)))
  const days = useSlideSwipe((by) => select(addDays(day.day, by)))
  return (
    <>
      <div {...weeks}><DayStrip days={week.map(stripDay)} selected={day.day} onSelect={select} /></div>
      <div className="cal-ph__day flex min-h-0 flex-1 flex-col" data-testid="phone-day" {...days.handlers}>
        <div ref={days.layer} className="flex min-h-0 flex-1 flex-col">
          <TimeGrid days={[day]} pxPerHour={PX_PER_HOUR} zone={zone} now={now} bare={bare} data={data} owner={owner} sheet focusable onDrop={onDrop} onOpenDue={() => setDue(true)} />
        </div>
      </div>
      {due && <DueSheet day={day} data={data} owner={owner} zone={zone} onClose={() => setDue(false)} />}
    </>
  )
}

/** The week the chosen day is in, as read and drawn. */
function usePhoneWeek(owner: string | undefined) {
  const { today, zone } = useToday()
  const selected = useCalendarUi().anchor ?? today
  const dates = weekOf(selected, today)
  const read = useCalendar(owner, dates[0]!)
  const defaultSchedule = useCalendarSettings(owner).data?.defaultScheduleId
  const data = read.data ?? unreadCalendar(zone)
  const week = dates.map((date) => dayModel(data, date, zone, today, defaultSchedule))
  return { read, data, week, selected, zone, day: week.find((other) => other.day === selected)! }
}

/** The phone's home (FR-002): the day as the grid the desktop has, or the Agenda, a list a day from today, or a small month. Nothing scrolls sideways. */
export function PhoneCalendar() {
  const { owner } = useCalendarOwner()
  const { read, data, week, selected, day, zone } = usePhoneWeek(owner)
  const { drop, error } = useDrop(owner, zone)
  const [view, setView] = useState<NarrowView>("day")
  const home = { data, owner, week, day, bare: !read.data, onDrop: drop }
  // A day's name in the list opens that day.
  const openDay = (next: string) => { setCalendarUi({ anchor: next }); setView("day") }
  return (
    <EditorHost page><div className="cal cal-ph" data-tabs={useContext(UnderStripContext) ? "" : undefined} data-testid="calendar-page">
      <PhoneTop view={view} onView={setView} day={day} data={read.data} owner={owner} onDrop={drop} />
      {read.isError && !read.data && <ReadFailed error={read.error} onRetry={() => void read.refetch()} />}
      {error && <InlineMessage level="warning" role="alert" className="flex-none px-5 pb-2 text-[12.5px]">{error}</InlineMessage>}
      {view === "day" && <DayHome {...home} />}
      {view === "agenda" && <TabAgenda owner={owner} sheet onOpenDay={openDay} />}
      {view === "month" && <SmallMonth owner={owner} selected={selected} onSelect={select} sheet focusable />}
      {read.data && view !== "month" && <ListBar data={read.data} owner={owner} sheet />}
      <FocusedSeries owner={owner} sheet />
    </div></EditorHost>
  )
}
