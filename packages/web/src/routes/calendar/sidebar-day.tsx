import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ChevronLeft, ChevronRight } from "@/components/ui/icon"
import type { CalendarWire } from "@/lib/calendar-api"
import { ChangesBanner } from "./changes-banner"
import { TimeGrid } from "./grid/time-grid"
import { useDrop } from "./grid/use-drop"
import { CalendarLists } from "./lists/lists"
import { dayModel, gridWindow, type DayModel } from "./model"
import { DeadlineCard } from "./phone/deadline-card"
import { ReadState } from "./read-state"
import { OverCapacity } from "./status"
import { TurnOn } from "./turn-on"
import { addDays, dayLong, dayMonth } from "./time"
import { useCalendar, useCalendarOwner, useCalendarSettings, useToday } from "./use-calendar"

const PX_PER_HOUR = 52
const AHEAD = 21

function Heading({ day, today, onSelect }: { day: string; today: string; onSelect: (day: string | undefined) => void }) {
  return (
    <header className="flex items-center gap-1 px-2 pb-2">
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{day === today ? "Today" : dayLong(day)}</h2>
        {day === today && <p className="text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">{dayMonth(day)}</p>}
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
      <ChangesBanner changes={data.changedSinceSeen} lastRun={data.lastRun} owner={owner} sheet={false} />
      <OverCapacity days={[day]} owner={owner} />
      <DeadlineCard day={day} upcoming={data.deadlines} calendarZone={data.timeZone} owner={owner} sheet={false} />
      {error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{error}</p>}
      <div className="min-w-0 rounded-[var(--radius-lg)] bg-surface-secondary py-2 pr-1">
        <TimeGrid days={[day]} window={gridWindow([day], data.schedules)} pxPerHour={PX_PER_HOUR} zone={zone} now={now} data={data} owner={owner} sheet={false} onDrop={drop} />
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
  const read = useCalendar(owner, [day, addDays(day, AHEAD)], settings.data?.enabled !== false)
  if (settings.data?.enabled === false) return <TurnOn owner={owner} />
  return (
    <>
      <Heading day={day} today={today} onSelect={setStepped} />
      {read.data
        ? <Day data={read.data} day={dayModel(read.data, day, zone, today)} owner={owner} />
        : <ReadState failed={read.isError} error={read.error} onRetry={() => void read.refetch()} />}
    </>
  )
}
