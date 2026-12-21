import { useState } from "react"
import { ChevronDown } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { CalendarWire } from "@/lib/calendar-api"
import { MonthGrid } from "../todos/pickers/month-grid"
import { DayStrip } from "./day-strip"
import { AddMenu } from "./editors/add-menu"
import { EditorHost } from "./editors/editor-host"
import { DayOff } from "./grid/day-header"
import { TimeGrid } from "./grid/time-grid"
import { useDrop } from "./grid/use-drop"
import { ListRowsFrame } from "./lists/list-names"
import { ListRows } from "./lists/lists"
import { dayModel, isDayOff, stripDay, unreadCalendar, weekOf, type DayModel } from "./model"
import { ReadFailed } from "./read-state"
import { StatusButton } from "./runs/status-button"
import { SideDay, SIDEBAR_PX_PER_HOUR, SideTop } from "./sidebar-frame"
import { dayFull } from "./time"
import { TurnOn } from "./turn-on"
import { useCalendar, useCalendarOwner, useCalendarSettings, useToday } from "./use-calendar"
import { useSeries } from "./use-series"

/** The day's name, which opens the app's own month to choose another. */
function PickDay({ day, today, onSelect }: { day: string; today: string; onSelect: (day: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`${dayFull(day)}. Choose a day`}>{dayFull(day)}<ChevronDown size={12} aria-hidden /></button>
      </PopoverTrigger>
      <PopoverContent aria-label="Choose a day" className="w-[252px] p-2.5">
        <MonthGrid selected={day} today={today} testPrefix="side" onPick={(next) => { onSelect(next); setOpen(false) }} />
      </PopoverContent>
    </Popover>
  )
}

/** The scheduler, at the foot, and only when it has something to say: what it moved, or that it needs somebody. */
function Scheduler({ data, owner, day }: { data: CalendarWire; owner: string | undefined; day: DayModel }) {
  return (
    <StatusButton
      data={data} owner={owner} days={[day]} sheet={false}
      face={({ label, tone }) => (tone === "quiet"
        ? <button type="button" hidden />
        : <button type="button" className="cal-row" data-warn={tone === "warn" ? "" : undefined}><ChevronDown size={12} aria-hidden className="-rotate-90" /><span>Scheduler</span><span className="cal-grow" /><b>{label}</b></button>)}
    />
  )
}

/** The week the day shown is in, as read: today's unless stepped away from (FR-002). */
function useSideWeek(owner: string | undefined) {
  const { zone, today } = useToday()
  const settings = useCalendarSettings(owner).data
  const [stepped, setStepped] = useState<string>()
  const day = stepped ?? today
  const week = weekOf(day, today)
  const on = settings?.enabled !== false
  const read = useCalendar(owner, week[0]!, on)
  // The lists count these, and are only drawn once the calendar is read: asked for there, they would wait for it.
  useSeries(owner, on)
  const data = read.data ?? unreadCalendar(zone)
  const days = week.map((date) => dayModel(data, date, zone, today, settings?.defaultScheduleId))
  const select = (next: string) => setStepped(next === today ? undefined : next)
  return { off: settings?.enabled === false, read, data, day, days, shown: days.find((other) => other.day === day)!, select }
}

type SideWeek = ReturnType<typeof useSideWeek>

/** The day's hours, and the lists under them. */
function Day({ owner, week }: { owner: string | undefined; week: SideWeek }) {
  const { zone, now } = useToday()
  const { drop, error } = useDrop(owner, zone)
  const { read, data, shown } = week
  return (
    <>
      {read.isError && !read.data && <ReadFailed error={read.error} onRetry={() => void read.refetch()} />}
      {error && <p role="alert" className="cal-said">{error}</p>}
      <TimeGrid days={[shown]} pxPerHour={SIDEBAR_PX_PER_HOUR} zone={zone} now={now} bare={!read.data} data={data} owner={owner} sheet={false} onDrop={drop} />
      {read.data ? <ListRows data={read.data} owner={owner} sheet={false} first={<Scheduler data={read.data} owner={owner} day={shown} />} /> : <ListRowsFrame />}
    </>
  )
}

export default function SidebarDay() {
  const { zone, today } = useToday()
  const { owner } = useCalendarOwner()
  const week = useSideWeek(owner)
  const { day, days, shown, data, select } = week
  if (week.off) return <><SideTop /><TurnOn owner={owner} /></>
  return (
    <EditorHost>
      <SideTop add={<AddMenu day={day < today ? today : day} owner={owner} zone={zone} quiet />} />
      <SideDay day={day} onSelect={select} pick={<PickDay day={day} today={today} onSelect={select} />} off={isDayOff(shown) && <DayOff timeOff={shown.timeOff} calendarZone={data.timeZone} owner={owner} sheet={false} />} />
      <DayStrip days={days.map(stripDay)} selected={day} onSelect={select} />
      <Day owner={owner} week={week} />
    </EditorHost>
  )
}
