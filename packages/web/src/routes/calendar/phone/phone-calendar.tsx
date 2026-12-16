import { useRef, useState } from "react"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { Button } from "@/components/ui/button"
import { ChevronLeft, ChevronRight } from "@/components/ui/icon"
import type { CalendarWire } from "@/lib/calendar-api"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { AddMenu } from "../editors/add-menu"
import { DayMenu } from "../editors/day-menu"
import { CalendarLists } from "../lists/lists"
import { TimeGrid } from "../grid/time-grid"
import { useDrop } from "../grid/use-drop"
import { dayModel, daysFrom, isDayOff, type DayModel, type ViewMode } from "../model"
import { ViewSwitch } from "../view-switch"
import { PhoneMonth } from "./phone-month"
import { OwnerSwitch } from "../owner-switch"
import { ReadState } from "../read-state"
import { SchedulerBar } from "../runs/scheduler-bar"
import { OverCapacity, SyncStatus } from "../status"
import { addDays, dayLong, daysBetween, dayMonth, monthLabel } from "../time"
import { useCalendar, useCalendarOwner, useCalendarSettings, useToday } from "../use-calendar"
import { AgendaList } from "./agenda-list"
import { DayStrip } from "./day-strip"
import { DeadlineCard } from "./deadline-card"

const SWIPE_PX = 60
/** An hour of the phone's day is this tall: a block of 15 minutes is 22px, and its touch area reaches up to 44px. */
const PX_PER_HOUR = 88

/** A sideways swipe steps a day; a scroll, which is mostly up and down, does not. */
function useSwipe(step: (by: number) => void) {
  const from = useRef<{ x: number; y: number } | null>(null)
  return {
    onTouchStart: (event: React.TouchEvent) => { from.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY } },
    onTouchEnd: (event: React.TouchEvent) => {
      if (!from.current) return
      const dx = event.changedTouches[0]!.clientX - from.current.x
      const dy = event.changedTouches[0]!.clientY - from.current.y
      from.current = null
      if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1)
    },
  }
}

function subtitle(day: DayModel): string {
  const load = day.load
  if (isDayOff(day)) return [day.isToday && "Today", "Day off"].filter(Boolean).join(" · ")
  const planned = load && `${formatMinutes(load.plannedMin)} planned · ${formatMinutes(Math.max(0, load.freeMin - load.plannedMin))} free`
  return [day.isToday && "Today", planned || dayMonth(day.day)].filter(Boolean).join(" · ")
}

interface HomeProps {
  data: CalendarWire
  owner: string | undefined
  week: DayModel[]
  day: DayModel
  select: (day: string) => void
}

function DayHome({ data, owner, week, day, select }: HomeProps) {
  const { zone, now, today } = useToday()
  const { drop, error } = useDrop(owner, zone)
  const swipe = useSwipe((by) => select(addDays(day.day, by)))
  return (
    <>
      <DayStrip days={week} selected={day.day} onSelect={select} />
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon" aria-label="Previous week" onClick={() => select(addDays(day.day, -7))} className="!size-11"><ChevronLeft aria-hidden /></Button>
        <Button variant="ghost" disabled={day.day === today} onClick={() => select(today)} className="!h-11">Today</Button>
        <Button variant="ghost" size="icon" aria-label="Next week" onClick={() => select(addDays(day.day, 7))} className="!size-11"><ChevronRight aria-hidden /></Button>
        <span className="flex-1" />
        <DayMenu day={day} owner={owner} sheet />
      </div>
      <DeadlineCard day={day} upcoming={data.deadlines} calendarZone={data.timeZone} owner={owner} sheet />
      <SchedulerBar data={data} owner={owner} sheet />
      <OverCapacity days={[day]} owner={owner} />
      {error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{error}</p>}
      <div {...swipe}>
        {/* The same grid as the desktop's, a tap on an empty hour opens a sheet to make something there. */}
        <TimeGrid days={[day]} pxPerHour={PX_PER_HOUR} zone={zone} now={now} data={data} owner={owner} sheet focusable onDrop={drop} hoursClassName="h-[max(20rem,calc(100dvh-26rem))]" />
      </div>
      <CalendarLists data={data} owner={owner} sheet />
    </>
  )
}

function WeekHome({ data, owner, week }: Pick<HomeProps, "data" | "owner" | "week">) {
  const { zone, now } = useToday()
  return (
    <>
      <SchedulerBar data={data} owner={owner} sheet />
      {week.map((day) => (
        <section key={day.day} aria-label={dayLong(day.day)} className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">{dayLong(day.day)}{day.isToday && " · Today"}</h2>
            <DayMenu day={day} owner={owner} sheet />
          </div>
          <DeadlineCard day={day} upcoming={data.deadlines} calendarZone={data.timeZone} owner={owner} sheet />
          <AgendaList day={day} zone={zone} now={now} data={data} owner={owner} sheet />
        </section>
      ))}
      <CalendarLists data={data} owner={owner} sheet only="repeating" />
    </>
  )
}

/** The seven days, from today in whole weeks, that hold `day`. */
export function weekOf(day: string, today: string): string[] {
  return daysFrom(addDays(today, Math.floor(daysBetween(today, day) / 7) * 7), 7)
}

/** The week the chosen day is in, as read and drawn. */
function usePhoneWeek(owner: string | undefined) {
  const { today, zone } = useToday()
  const selected = useCalendarUi().anchor ?? today
  const dates = weekOf(selected, today)
  const read = useCalendar(owner, dates[0]!)
  const defaultSchedule = useCalendarSettings(owner).data?.defaultScheduleId
  const week = read.data ? dates.map((date) => dayModel(read.data, date, zone, today, defaultSchedule)) : []
  return { read, week, selected, day: week.find((other) => other.day === selected), zone }
}

interface HeadingProps {
  view: ViewMode
  selected: string
  day: DayModel | undefined
  owner: string | undefined
  zone: string
}

function Heading({ view, selected, day, owner, zone }: HeadingProps) {
  const shown = view === "day" ? day : undefined
  const title = view === "week" ? "Week" : view === "month" ? monthLabel(selected) : dayLong(selected)
  return (
    <header className="flex flex-col gap-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[length:var(--text-title2)] font-[var(--weight-bold)] text-[var(--text-primary)]">{title}</h1>
          {shown && <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{subtitle(shown)}</p>}
        </div>
        <AddMenu day={selected} owner={owner} zone={zone} sheet />
      </div>
    </header>
  )
}

/** The phone's home (FR-002): the day as the grid the desktop has, or the week as lists, or a small month. Nothing scrolls sideways. */
export function PhoneCalendar() {
  const { owner, options } = useCalendarOwner()
  const { read, week, selected, day, zone } = usePhoneWeek(owner)
  const [view, setView] = useState<ViewMode>("day")
  const data = read.data
  return (
    <PageScaffold scrollLabel="Calendar">
      <div className="flex min-w-0 flex-col gap-2 pb-4 pt-3">
        <Heading view={view} selected={selected} day={day} owner={owner} zone={zone} />
        <ViewSwitch value={view} onChange={setView} />
        <OwnerSwitch owner={owner} options={options} />
        {!data || !day ? <ReadState failed={read.isError} error={read.error} onRetry={() => void read.refetch()} /> : (
          <>
            <SyncStatus sync={data.sync} />
            {view === "week" && <WeekHome data={data} owner={owner} week={week} />}
            {view === "day" && <DayHome data={data} owner={owner} week={week} day={day} select={(next) => setCalendarUi({ anchor: next })} />}
            {view === "month" && <PhoneMonth owner={owner} selected={selected} />}
          </>
        )}
      </div>
    </PageScaffold>
  )
}
