import { useState } from "react"
import { ChevronDown } from "@/components/ui/icon"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { CalendarWire } from "@/lib/calendar-api"
import { MonthGrid } from "../todos/pickers/month-grid"
import { AgendaView } from "./agenda/agenda-view"
import { agendaStep } from "./agenda/pages"
import { DayStrip } from "./day-strip"
import { AddMenu } from "./editors/add-menu"
import { EditorHost } from "./editors/editor-host"
import { DayOff } from "./grid/day-header"
import { TimeGrid } from "./grid/time-grid"
import { useDrop } from "./grid/use-drop"
import { ListRowsFrame } from "./lists/list-names"
import { ListRows } from "./lists/lists"
import { dayModel, isDayOff, stripDay, unreadCalendar, weekOf, type DayModel } from "./model"
import { SmallMonth } from "./month/small-month"
import { ReadFailed } from "./read-state"
import { StatusButton } from "./runs/status-button"
import { SideDay, sideName, SideName, SIDEBAR_PX_PER_HOUR, SideTop, VIEW_BUTTON, ViewName } from "./sidebar-frame"
import { useSideView } from "./sidebar-view"
import { addDays, addMonths } from "./time"
import { TurnOn } from "./turn-on"
import { useCalendar, useCalendarOwner, useCalendarSettings, useToday } from "./use-calendar"
import { useSeries } from "./use-series"
import { NARROW_VIEWS, type NarrowView } from "./view-switch"
import { InlineMessage } from "@/components/ui/inline-message"

/** The name of what is shown, which opens the app's own month to choose a day. The Agenda has none before today. */
function PickDay({ view, day, today, onSelect }: { view: NarrowView; day: string; today: string; onSelect: (day: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`${sideName(view, day)}. Choose a day`}><SideName view={view} day={day} /></button>
      </PopoverTrigger>
      <PopoverContent aria-label="Choose a day" className="w-[252px] p-2.5">
        <MonthGrid selected={day} today={today} min={view === "agenda" ? today : undefined} testPrefix="side" onPick={(next) => { onSelect(next); setOpen(false) }} />
      </PopoverContent>
    </Popover>
  )
}

/** Day, Agenda or Month. */
function Views({ view, onView }: { view: NarrowView; onView: (view: NarrowView) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`View: ${NARROW_VIEWS.find((one) => one.id === view)!.label}`} className={VIEW_BUTTON}><ViewName view={view} /></button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={view} onValueChange={(next) => onView(next as NarrowView)}>
          {NARROW_VIEWS.map((one) => <DropdownMenuRadioItem key={one.id} value={one.id}>{one.label}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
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

/** Where the sidebar is looking, which is its own and not the tab's: the day stepped to, and the day at the top of its Agenda. */
function useSidePlace(today: string) {
  const [asked, setAsked] = useState<{ day?: string; after?: string; moved: number }>({ moved: 0 })
  const [top, setTop] = useState<string>()
  const select = (next: string, after?: string) => setAsked(({ moved }) => ({ day: next === today ? undefined : next, after, moved: moved + 1 }))
  return { day: asked.day ?? today, place: { anchor: asked.day, after: asked.after, moved: asked.moved }, top: top ?? today, setTop, select }
}

/** The week `day` is in, as read. */
function useSideWeek(owner: string | undefined, day: string) {
  const { zone, today } = useToday()
  const settings = useCalendarSettings(owner).data
  const week = weekOf(day, today)
  const on = settings?.enabled !== false
  const read = useCalendar(owner, week[0]!, on)
  // The lists count these, and are only drawn once the calendar is read: asked for there, they would wait for it.
  useSeries(owner, on)
  const data = read.data ?? unreadCalendar(zone)
  const days = week.map((date) => dayModel(data, date, zone, today, settings?.defaultScheduleId))
  return { off: settings?.enabled === false, read, data, days, shown: days.find((other) => other.day === day)! }
}

type SideWeek = ReturnType<typeof useSideWeek>

/** The day's hours. */
function Hours({ owner, week }: { owner: string | undefined; week: SideWeek }) {
  const { zone, now } = useToday()
  const { drop, error } = useDrop(owner, zone)
  const { read, data, shown } = week
  return (
    <>
      {read.isError && !read.data && <ReadFailed error={read.error} onRetry={() => void read.refetch()} />}
      {error && <InlineMessage level="warning" role="alert" className="flex-none px-5 pb-2 text-[12.5px]">{error}</InlineMessage>}
      <TimeGrid days={[shown]} pxPerHour={SIDEBAR_PX_PER_HOUR} zone={zone} now={now} bare={!read.data} data={data} owner={owner} sheet={false} onDrop={drop} />
    </>
  )
}

/** A step from `day`: a day, seven days of the Agenda, which begins today, or a month. */
function stepFrom(view: NarrowView, day: string, by: 1 | -1, today: string): { anchor: string; after?: string } {
  if (view === "agenda") return agendaStep(day, by, today)
  return { anchor: view === "month" ? addMonths(day, by) : addDays(day, by) }
}

interface ViewProps { owner: string | undefined; week: SideWeek; at: ReturnType<typeof useSidePlace>; view: NarrowView; onView: (view: NarrowView) => void }

/** What the view shows: the week's row of days and the day's hours, or the list from today, or a small month. */
function View({ owner, week, at, view, onView }: ViewProps) {
  const { day, place, setTop, select } = at
  if (view === "agenda") return <AgendaView owner={owner} place={place} onTop={setTop} sheet={false} onOpenDay={(next) => { select(next); onView("day") }} />
  if (view === "month") return <SmallMonth owner={owner} selected={day} onSelect={select} sheet={false} />
  return <><DayStrip days={week.days.map(stripDay)} selected={day} onSelect={select} /><Hours owner={owner} week={week} /></>
}

/** The row under the title: the name of what is shown, the view, and the steps. */
function Row({ owner, week, at, view, onView }: ViewProps) {
  const { today } = useToday()
  const { shown, data } = week
  const agenda = view === "agenda"
  const day = agenda ? at.top : at.day
  return (
    <SideDay
      view={view} day={day} first={agenda && day <= today} onStep={(by) => { const to = stepFrom(view, day, by, today); at.select(to.anchor, to.after) }}
      pick={<PickDay view={view} day={day} today={today} onSelect={(next) => at.select(next)} />}
      off={view === "day" && isDayOff(shown) && <DayOff timeOff={shown.timeOff} calendarZone={data.timeZone} owner={owner} sheet={false} />}
      views={<Views view={view} onView={onView} />}
    />
  )
}

export default function SidebarDay() {
  const { zone, today } = useToday()
  const { owner } = useCalendarOwner()
  const [view, onView] = useSideView()
  const at = useSidePlace(today)
  const day = view === "agenda" ? at.top : at.day
  // The Agenda is from today on, whatever day the others were left on: its first page is this week's read.
  const week = useSideWeek(owner, view === "agenda" ? today : at.day)
  const { data } = week.read
  if (week.off) return <><SideTop /><TurnOn owner={owner} /></>
  const props = { owner, week, at, view, onView }
  return (
    <EditorHost>
      <SideTop add={<AddMenu day={day < today ? today : day} owner={owner} zone={zone} quiet />} />
      <Row {...props} />
      <View {...props} />
      {data ? <ListRows data={data} owner={owner} sheet={false} first={<Scheduler data={data} owner={owner} day={week.shown} />} /> : <ListRowsFrame />}
    </EditorHost>
  )
}
