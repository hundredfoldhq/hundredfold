import { useRef, useState } from "react"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { Button } from "@/components/ui/button"
import { Calendar, ChevronLeft, ChevronRight } from "@/components/ui/icon"
import type { CalendarWire } from "@/lib/calendar-api"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { ChangesBanner } from "../changes-banner"
import { AddMenu } from "../editors/add-menu"
import { DayMenu } from "../editors/day-menu"
import { CalendarLists } from "../lists/lists"
import { dayModel, daysFrom, type DayModel } from "../model"
import { OwnerSwitch } from "../owner-switch"
import { ReadState } from "../read-state"
import { OverCapacity, SyncStatus } from "../status"
import { addDays, dayLong, daysBetween, dayMonth } from "../time"
import { useCalendar, useCalendarOwner, useToday } from "../use-calendar"
import { AgendaList } from "./agenda-list"
import { DayStrip } from "./day-strip"
import { DeadlineCard } from "./deadline-card"

/** Far enough past the week for "next deadline" to have something to say. */
const AHEAD = 21
const SWIPE_PX = 60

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
  const swipe = useSwipe((by) => select(addDays(day.day, by)))
  return (
    <>
      <DayStrip days={week} selected={day.day} onSelect={select} />
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="icon" aria-label="Previous week" onClick={() => select(addDays(day.day, -7))} className="!size-11"><ChevronLeft aria-hidden /></Button>
        <Button variant="ghost" disabled={day.day === today} onClick={() => select(today)} className="!h-11">Today</Button>
        <Button variant="ghost" size="icon" aria-label="Next week" onClick={() => select(addDays(day.day, 7))} className="!size-11"><ChevronRight aria-hidden /></Button>
      </div>
      <DeadlineCard day={day} upcoming={data.deadlines} calendarZone={data.timeZone} owner={owner} sheet />
      <ChangesBanner changes={data.changedSinceSeen} lastRun={data.lastRun} owner={owner} sheet />
      <OverCapacity days={[day]} owner={owner} />
      <div {...swipe}>
        <AgendaList day={day} zone={zone} now={now} data={data} owner={owner} sheet />
      </div>
      <CalendarLists data={data} owner={owner} sheet />
    </>
  )
}

function WeekHome({ data, owner, week }: Pick<HomeProps, "data" | "owner" | "week">) {
  const { zone, now } = useToday()
  return (
    <>
      <ChangesBanner changes={data.changedSinceSeen} lastRun={data.lastRun} owner={owner} sheet />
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
  const read = useCalendar(owner, [dates[0]!, addDays(dates[0]!, AHEAD)])
  const week = read.data ? dates.map((date) => dayModel(read.data, date, zone, today)) : []
  return { read, week, selected, day: week.find((other) => other.day === selected), zone }
}

interface HeadingProps {
  whole: boolean
  selected: string
  day: DayModel | undefined
  owner: string | undefined
  zone: string
  onToggle: () => void
}

function Heading({ whole, selected, day, owner, zone, onToggle }: HeadingProps) {
  const shown = whole ? undefined : day
  return (
    <header className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[length:var(--text-title2)] font-[var(--weight-bold)] text-[var(--text-primary)]">{whole ? "Week" : dayLong(selected)}</h1>
        {shown && <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{subtitle(shown)}</p>}
      </div>
      {shown && <DayMenu day={shown} owner={owner} sheet />}
      <Button variant="secondary" onClick={onToggle} className="!h-11 flex-none">{whole ? "Day" : "Week"}</Button>
      <AddMenu day={selected} owner={owner} zone={zone} sheet />
    </header>
  )
}

/** The phone's daily home (FR-002): one day, its lists, and View all for the week. Nothing scrolls sideways. */
export function PhoneCalendar() {
  const { owner, options } = useCalendarOwner()
  const { read, week, selected, day, zone } = usePhoneWeek(owner)
  const [whole, setWhole] = useState(false)
  const toggle = () => setWhole((now) => !now)
  const data = read.data
  return (
    <PageScaffold scrollLabel="Calendar">
      <div className="flex min-w-0 flex-col gap-2 pb-4 pt-3">
        <Heading whole={whole} selected={selected} day={day} owner={owner} zone={zone} onToggle={toggle} />
        <OwnerSwitch owner={owner} options={options} />
        {!data || !day ? <ReadState failed={read.isError} error={read.error} onRetry={() => void read.refetch()} /> : (
          <>
            <SyncStatus sync={data.sync} />
            {whole
              ? <WeekHome data={data} owner={owner} week={week} />
              : <DayHome data={data} owner={owner} week={week} day={day} select={(next) => setCalendarUi({ anchor: next })} />}
            <Button variant="secondary" onClick={toggle} className="!h-11 w-full justify-between">
              <span className="flex items-center gap-2"><Calendar aria-hidden />{whole ? "Back to the day" : "View all"}</span>
              <span className="text-[12px] text-[var(--text-secondary)]">{whole ? "Day view" : "Week view"}</span>
            </Button>
          </>
        )}
      </div>
    </PageScaffold>
  )
}
