import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ChevronLeft, ChevronRight } from "@/components/ui/icon"
import { dragRegionProps } from "@/components/shell/window-chrome/window-chrome"
import type { CalendarWire } from "@/lib/calendar-api"
import { TimeGrid } from "./grid/time-grid"
import { useDrop } from "./grid/use-drop"
import { CalendarLists } from "./lists/lists"
import { dayModel, type DayModel } from "./model"
import { DeadlineCard } from "./phone/deadline-card"
import { ReadState } from "./read-state"
import { SchedulerBar } from "./runs/scheduler-bar"
import { OverCapacity } from "./status"
import { TurnOn } from "./turn-on"
import { addDays, dayLong, dayMonth, weekdayShort } from "./time"
import { useCalendar, useCalendarOwner, useCalendarSettings, useToday } from "./use-calendar"

const PX_PER_HOUR = 52
/** The hours scroll inside this height, under the day's deadlines and the repeats that have no hour. */
const HOURS_HEIGHT = "h-[min(560px,60dvh)]"

function Heading({ day, today, onSelect }: { day: string; today: string; onSelect: (day: string | undefined) => void }) {
  return (
    // The sidebar's top row, so on the desktop shell it steps over the macOS window buttons (the notch is 0 elsewhere,
    // window-chrome.css) as the chat and console lists' headers do, and its empty space moves the window.
    <header {...dragRegionProps()} data-window-top-row="" className="flex items-center gap-1 px-2 pb-2 pl-[calc(0.5rem+var(--window-controls-notch))]">
      <div {...dragRegionProps()} className="min-w-0 flex-1">
        <h2 {...dragRegionProps()} className="truncate text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{day === today ? "Today" : dayLong(day)}</h2>
        {day === today && <p {...dragRegionProps()} className="text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">{`${weekdayShort(day)} ${dayMonth(day)}`}</p>}
      </div>
      {day !== today && <Button variant="secondary" size="sm" onClick={() => onSelect(undefined)}>Today</Button>}
      <Button variant="ghost" size="icon-sm" aria-label="Previous day" onClick={() => onSelect(addDays(day, -1))}><ChevronLeft aria-hidden /></Button>
      <Button variant="ghost" size="icon-sm" aria-label="Next day" onClick={() => onSelect(addDays(day, 1))}><ChevronRight aria-hidden /></Button>
    </header>
  )
}

function Day({ data, day, owner }: { data: CalendarWire; day: DayModel; owner: string | undefined }) {
  const { zone, now } = useToday()
  const { drop, error } = useDrop(owner, zone)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <SchedulerBar data={data} owner={owner} sheet={false} />
      <OverCapacity days={[day]} owner={owner} />
      <DeadlineCard day={day} upcoming={data.deadlines} calendarZone={data.timeZone} owner={owner} sheet={false} />
      {error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{error}</p>}
      <div className="min-w-0 rounded-[var(--radius-lg)] bg-surface-secondary py-2 pr-1">
        <TimeGrid days={[day]} pxPerHour={PX_PER_HOUR} zone={zone} now={now} data={data} owner={owner} sheet={false} onDrop={drop} hoursClassName={HOURS_HEIGHT} />
      </div>
      <CalendarLists data={data} owner={owner} sheet={false} />
    </div>
  )
}

/** The sidebar's day: today's unless stepped away from (FR-002). */
export default function SidebarDay() {
  const { zone, today } = useToday()
  const { owner } = useCalendarOwner()
  const settings = useCalendarSettings(owner)
  const [stepped, setStepped] = useState<string>()
  const day = stepped ?? today
  const read = useCalendar(owner, day, settings.data?.enabled !== false)
  if (settings.data?.enabled === false) return <TurnOn owner={owner} />
  return (
    <>
      <Heading day={day} today={today} onSelect={setStepped} />
      {read.data
        ? <Day data={read.data} day={dayModel(read.data, day, zone, today, settings.data?.defaultScheduleId)} owner={owner} />
        : <ReadState failed={read.isError} error={read.error} onRetry={() => void read.refetch()} />}
    </>
  )
}
