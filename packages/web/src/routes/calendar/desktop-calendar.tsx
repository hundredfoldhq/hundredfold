import { useRef } from "react"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { Button } from "@/components/ui/button"
import { ChevronLeft, ChevronRight, RefreshCw } from "@/components/ui/icon"
import { replanFromNow, type CalendarWire } from "@/lib/calendar-api"
import { setCalendarUi, useCalendarUi } from "./calendar-store"
import { AddMenu } from "./editors/add-menu"
import { useDrop } from "./grid/use-drop"
import { usePaneWidth } from "./grid/use-pane-width"
import { TimeGrid } from "./grid/time-grid"
import { CalendarHeading } from "./heading"
import { CalendarLists } from "./lists/lists"
import { dayModel, monthBounds, monthGrid, readBounds, viewDays, weekDayCount, type DayModel, type ViewMode } from "./model"
import { MonthView } from "./month/month-view"
import { monthCells } from "./month/month-model"
import { OwnerSwitch } from "./owner-switch"
import { ReadState } from "./read-state"
import { SchedulerBar } from "./runs/scheduler-bar"
import { OverCapacity, SyncStatus } from "./status"
import { addDays, addMonths, monthLabel, spanLabel } from "./time"
import { useCalendarBetween, useCalendarOwner, useCalendarSettings, useCalendarWrite, useToday } from "./use-calendar"
import { useSeries } from "./use-series"
import { ViewSwitch } from "./view-switch"

const PX_PER_HOUR = 48
/** The hours scroll inside this height; day names, Due and Any time stay above them. */
const HOURS_HEIGHT = "h-[clamp(360px,calc(100dvh-17rem),1400px)]"

/** FR-036, in one step: unfinished, unpinned work before now is placed again. */
function Replan({ owner }: { owner: string | undefined }) {
  const write = useCalendarWrite()
  return (
    <>
      <Button variant="secondary" disabled={write.pending} onClick={() => write.run(() => replanFromNow(owner))}>
        <RefreshCw aria-hidden />
        Re-plan from now
      </Button>
      {write.error && <p role="alert" className="text-[12.5px] text-[var(--system-red)]">{write.error}</p>}
    </>
  )
}

const STEP_NAME: Record<ViewMode, string> = { day: "day", week: "week", month: "month" }

/** Previous and Next step a day, seven days or a month, whatever the view shows. */
function stepped(anchor: string, mode: ViewMode, direction: 1 | -1): string {
  if (mode === "month") return addMonths(anchor, direction)
  return addDays(anchor, (mode === "day" ? 1 : 7) * direction)
}

function Controls({ anchor, mode, today }: { anchor: string; mode: ViewMode; today: string }) {
  const { owner, options } = useCalendarOwner()
  const { zone } = useToday()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="ghost" size="icon" aria-label={`Previous ${STEP_NAME[mode]}`} onClick={() => setCalendarUi({ anchor: stepped(anchor, mode, -1) })}><ChevronLeft aria-hidden /></Button>
      <Button variant="ghost" size="icon" aria-label={`Next ${STEP_NAME[mode]}`} onClick={() => setCalendarUi({ anchor: stepped(anchor, mode, 1) })}><ChevronRight aria-hidden /></Button>
      <Button variant="secondary" onClick={() => setCalendarUi({ anchor: undefined })}>Today</Button>
      <ViewSwitch value={mode} onChange={(next) => setCalendarUi({ mode: next })} />
      <span className="flex-1" />
      <OwnerSwitch owner={owner} options={options} />
      <Replan owner={owner} />
      <AddMenu day={anchor < today ? today : anchor} owner={owner} zone={zone} sheet={false} />
    </div>
  )
}

function Status({ data, days, owner }: { data: CalendarWire; days: DayModel[]; owner: string | undefined }) {
  return (
    <>
      <SyncStatus sync={data.sync} />
      <SchedulerBar data={data} owner={owner} sheet={false} />
      <OverCapacity days={days} owner={owner} />
    </>
  )
}

function Lists({ data, owner, withLists }: { data: CalendarWire; owner: string | undefined; withLists: boolean }) {
  return (
    // With the Calendar sidebar beside the tab, At risk and Unscheduled are there; Repeating is in every view.
    <div className="grid items-start gap-3 md:grid-cols-3">
      <CalendarLists data={data} owner={owner} sheet={false} only={withLists ? undefined : "repeating"} />
    </div>
  )
}

function Body({ data, days, owner, withLists }: { data: CalendarWire; days: DayModel[]; owner: string | undefined; withLists: boolean }) {
  const { zone, now } = useToday()
  const { drop, error } = useDrop(owner, zone)
  return (
    <>
      <Status data={data} days={days} owner={owner} />
      {error && <p role="alert" className="text-[12.5px] text-[var(--system-red)]">{error}</p>}
      <div className="min-w-0">
        <TimeGrid days={days} pxPerHour={PX_PER_HOUR} zone={zone} now={now} header data={data} owner={owner} sheet={false} focusable onDrop={drop} hoursClassName={HOURS_HEIGHT} />
      </div>
      <Lists data={data} owner={owner} withLists={withLists} />
    </>
  )
}

/** The month's own read: its weeks, which `readBounds` (from the first day, forty days) does not cover. */
function MonthBody({ data, owner, grid, withLists }: { data: CalendarWire; owner: string | undefined; grid: ReturnType<typeof monthGrid>; withLists: boolean }) {
  const { zone, today } = useToday()
  const series = useSeries(owner).data
  const defaultSchedule = useCalendarSettings(owner).data?.defaultScheduleId
  const cells = monthCells(data, grid, { zone, today, series: series ?? [], defaultScheduleId: defaultSchedule })
  const days = grid.days.map((day) => dayModel(data, day, zone, today, defaultSchedule))
  return (
    <>
      <Status data={data} days={days} owner={owner} />
      <MonthView month={grid.month} cells={cells} onOpen={(day) => setCalendarUi({ anchor: day, mode: "day" })} />
      <Lists data={data} owner={owner} withLists={withLists} />
    </>
  )
}

/** The calendar on a wide screen: the day, week or month. `withLists` for a shell with no Calendar sidebar. */
export function DesktopCalendar({ withLists }: { withLists: boolean }) {
  const { today, zone } = useToday()
  const ui = useCalendarUi()
  const { owner } = useCalendarOwner()
  const pane = useRef<HTMLDivElement>(null)
  // As many days as fit at about 132px, by the pane this is drawn in and not the window.
  const count = weekDayCount(usePaneWidth(pane))
  const anchor = ui.anchor ?? today
  const grid = monthGrid(anchor)
  const dates = viewDays(ui.mode, anchor, count)
  const read = useCalendarBetween(owner, ui.mode === "month" ? monthBounds(grid) : readBounds(anchor))
  const defaultSchedule = useCalendarSettings(owner).data?.defaultScheduleId
  const days = read.data && ui.mode !== "month" ? dates.map((day) => dayModel(read.data, day, zone, today, defaultSchedule)) : []
  return (
    <PageScaffold scrollLabel="Calendar">
      <div ref={pane} className="flex min-w-0 flex-col gap-2 pb-4">
        <CalendarHeading span={ui.mode === "month" ? monthLabel(grid.month) : spanLabel(dates[0]!, dates[dates.length - 1]!)} />
        <Controls anchor={anchor} mode={ui.mode} today={today} />
        {read.data
          ? ui.mode === "month"
            ? <MonthBody data={read.data} owner={owner} grid={grid} withLists={withLists} />
            : <Body data={read.data} days={days} owner={owner} withLists={withLists} />
          : <ReadState failed={read.isError} error={read.error} onRetry={() => void read.refetch()} />}
      </div>
    </PageScaffold>
  )
}
