import { useRef, useState } from "react"
import { ChevronLeft, ChevronRight, ListTodo } from "@/components/ui/icon"
import type { CalendarWire } from "@/lib/calendar-api"
import "./calendar.css"
import { setCalendarUi, useCalendarUi } from "./calendar-store"
import { AddMenu } from "./editors/add-menu"
import { EditorHost } from "./editors/editor-host"
import { useDrop } from "./grid/use-drop"
import { usePaneWidth } from "./grid/use-pane-width"
import { TimeGrid } from "./grid/time-grid"
import { riskRows } from "./lists/risk-rows"
import { ListPanel } from "./lists/lists"
import { FocusedSeries } from "./lists/repeating-list"
import { TabAgenda } from "./agenda/agenda-view"
import { agendaStep } from "./agenda/pages"
import { dayModel, monthBounds, monthGrid, readBounds, unreadCalendar, viewDays, weekDayCount, type DayModel, type MonthGrid, type ViewMode } from "./model"
import { MonthView } from "./month/month-view"
import { monthCells } from "./month/month-model"
import { useMonthLines } from "./month/use-month-lines"
import { OwnerSwitch } from "./owner-switch"
import { ReadFailed } from "./read-state"
import { StatusButton } from "./runs/status-button"
import { addDays, addMonths, spanParts } from "./time"
import { useCalendarBetween, useCalendarOwner, useCalendarSettings, useToday } from "./use-calendar"
import { useEmployeeNamer } from "./use-employee-namer"
import { useSeries } from "./use-series"
import { ViewSwitch } from "./view-switch"
import { InlineMessage } from "@/components/ui/inline-message"

const PX_PER_HOUR = 56

const STEP_NAME: Record<ViewMode, string> = { day: "day", week: "week", month: "month", agenda: "week" }

/** Previous and Next step a day, seven days or a month, whatever the view shows. The Agenda's start from the day at the top of it, and never go before today. */
function stepped(anchor: string, mode: ViewMode, direction: 1 | -1, today: string): { anchor: string; after?: string } {
  if (mode === "agenda") return agendaStep(anchor, direction, today)
  return { anchor: mode === "month" ? addMonths(anchor, direction) : addDays(anchor, (mode === "day" ? 1 : 7) * direction) }
}

/** The days a view is named by: the month, or the first and last day shown. */
const titleOf = (mode: ViewMode, dates: string[], grid: MonthGrid) => (mode === "month" ? spanParts(grid.month) : spanParts(dates[0]!, dates[dates.length - 1]!))

function Steps({ anchor, mode }: { anchor: string; mode: ViewMode }) {
  const { today } = useToday()
  const step = (direction: 1 | -1) => setCalendarUi(stepped(anchor, mode, direction, today))
  return (
    <div className="cal-bar__nav">
      <button type="button" className="cal-bt cal-bt--quiet cal-bt--icon" aria-label={`Previous ${STEP_NAME[mode]}`} disabled={mode === "agenda" && anchor <= today} onClick={() => step(-1)}><ChevronLeft size={16} aria-hidden /></button>
      <button type="button" className="cal-bt cal-bt--soft" onClick={() => setCalendarUi({ anchor: undefined })}>Today</button>
      <button type="button" className="cal-bt cal-bt--quiet cal-bt--icon" aria-label={`Next ${STEP_NAME[mode]}`} onClick={() => step(1)}><ChevronRight size={16} aria-hidden /></button>
    </div>
  )
}

interface BarProps {
  /** Undefined until the calendar has been read. */
  data: CalendarWire | undefined
  days: DayModel[]
  mode: ViewMode
  anchor: string
  title: ReturnType<typeof spanParts>
  lists: boolean
  onLists: () => void
  /** Nothing beside the tab shows what is at risk, so the button says how much is. */
  alone: boolean
}

function ListsButton({ data, open, onPress, alone }: { data: CalendarWire | undefined; open: boolean; onPress: () => void; alone: boolean }) {
  const risk = data && alone ? riskRows(data.atRisk).length : 0
  return (
    <button type="button" className={`cal-bt cal-bt--quiet ${risk ? "cal-bt--warn" : "cal-bt--icon"}`} aria-pressed={open} aria-label={`At risk, unscheduled and repeating${risk ? `: ${risk} at risk` : ""}`} title="At risk, unscheduled and repeating" onClick={onPress}>
      <ListTodo size={16} aria-hidden />
      {risk > 0 && risk}
    </button>
  )
}

/** The one row over the grid: what is shown, the way to other days, the scheduler's button, the lists, the view, and Add. */
function Bar({ data, days, mode, anchor, title, lists, onLists, alone }: BarProps) {
  const { owner, options } = useCalendarOwner()
  const { zone, today } = useToday()
  return (
    <header className="cal-bar">
      <h1>{title.days} <span>{title.year}</span></h1>
      <Steps anchor={anchor} mode={mode} />
      <span className="cal-grow" />
      <OwnerSwitch owner={owner} options={options} />
      {data && <StatusButton data={data} owner={owner} days={days} sheet={false} />}
      <ListsButton data={data} open={lists} onPress={onLists} alone={alone} />
      <ViewSwitch value={mode} onChange={(next) => setCalendarUi({ mode: next })} />
      <AddMenu day={anchor < today ? today : anchor} owner={owner} zone={zone} />
    </header>
  )
}

/** The hours of the days shown, drawn at once and filled in when the calendar has been read. */
function Hours({ data, days, owner, bare }: { data: CalendarWire; days: DayModel[]; owner: string | undefined; bare: boolean }) {
  const { zone, now } = useToday()
  const { drop, error } = useDrop(owner, zone)
  return (
    <>
      {error && <InlineMessage level="warning" role="alert" className="flex-none px-5 pb-2 text-[12.5px]">{error}</InlineMessage>}
      <TimeGrid days={days} pxPerHour={PX_PER_HOUR} zone={zone} now={now} header bare={bare} data={data} owner={owner} sheet={false} focusable onDrop={drop} />
    </>
  )
}

function Month({ data, owner, grid, bare }: { data: CalendarWire; owner: string | undefined; grid: MonthGrid; bare: boolean }) {
  const { zone, today } = useToday()
  const series = useSeries(owner).data ?? []
  const defaultScheduleId = useCalendarSettings(owner).data?.defaultScheduleId
  const nameOf = useEmployeeNamer()
  const room = useRef<HTMLDivElement>(null)
  const lines = useMonthLines(room, grid.days.length / 7)
  const cells = monthCells(data, grid, { zone, today, series, defaultScheduleId, nameOf }, lines)
  return <MonthView gridRef={room} bare={bare} month={grid.month} cells={cells} onOpen={(day) => setCalendarUi({ anchor: day, mode: "day" })} />
}

/** The days a read asks for: Month's own weeks, and for the others enough to count a Todo's blocks and the days beyond; the Agenda's are today's. */
const boundsOf = (mode: ViewMode, grid: MonthGrid, anchor: string, today: string) =>
  (mode === "month" ? monthBounds(grid) : readBounds(mode === "agenda" ? today : anchor))

/** What the view reads: its own weeks for Month, and for the others enough to count a Todo's blocks and the days beyond. The Agenda's
 *  first page is the read of today's, and the bar goes by the day at the top of its list: it never goes before today. */
function useShown(owner: string | undefined, width: number | null) {
  const { today, zone } = useToday()
  const { mode, anchor: chosen = today, listTop = today } = useCalendarUi()
  const agenda = mode === "agenda"
  const anchor = agenda ? listTop : chosen
  const grid = monthGrid(anchor)
  // As many days as fit at about 132px, by the pane this is drawn in and not the window.
  const dates = agenda ? [today] : viewDays(mode, anchor, weekDayCount(width))
  const read = useCalendarBetween(owner, boundsOf(mode, grid, anchor, today))
  const defaultSchedule = useCalendarSettings(owner).data?.defaultScheduleId
  const data = read.data ?? unreadCalendar(zone)
  const days = (mode === "month" ? grid.days : dates).map((day) => dayModel(data, day, zone, today, defaultSchedule))
  return { mode, anchor, grid, read, data, days, title: agenda ? spanParts(anchor) : titleOf(mode, dates, grid) }
}

const openDay = (day: string) => setCalendarUi({ anchor: day, mode: "day" })

/** The calendar on a wide screen: the day, week or month, to the edges of its pane. `withLists` where no Calendar sidebar is
 *  beside it to say what is at risk. */
export function DesktopCalendar({ withLists }: { withLists: boolean }) {
  const { owner } = useCalendarOwner()
  const main = useRef<HTMLDivElement>(null)
  const [lists, setLists] = useState(false)
  const { mode, anchor, grid, read, data, days, title } = useShown(owner, usePaneWidth(main))
  return (
    <EditorHost page><div className="cal cal-page" data-testid="calendar-page">
      <div ref={main} className="cal-main">
        <Bar data={read.data} days={days} mode={mode} anchor={anchor} title={title} lists={lists} onLists={() => setLists(!lists)} alone={withLists} />
        {read.isError && !read.data && <ReadFailed error={read.error} onRetry={() => void read.refetch()} />}
        {mode === "agenda" && <TabAgenda owner={owner} sheet={false} onOpenDay={openDay} />}
        {mode === "month" && <Month data={data} owner={owner} grid={grid} bare={!read.data} />}
        {(mode === "day" || mode === "week") && <Hours data={data} days={days} owner={owner} bare={!read.data} />}
      </div>
      {lists && read.data && <ListPanel data={read.data} owner={owner} sheet={false} />}
      <FocusedSeries owner={owner} sheet={false} />
    </div></EditorHost>
  )
}
