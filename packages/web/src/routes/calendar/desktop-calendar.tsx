import { PageScaffold } from "@/components/shell/page-scaffold"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { Button } from "@/components/ui/button"
import { ChevronLeft, ChevronRight, RefreshCw } from "@/components/ui/icon"
import { replanFromNow, type CalendarWire } from "@/lib/calendar-api"
import { setCalendarUi, useCalendarUi } from "./calendar-store"
import { ChangesBanner } from "./changes-banner"
import { AddMenu } from "./editors/add-menu"
import { useDrop } from "./grid/use-drop"
import { TimeGrid } from "./grid/time-grid"
import { CalendarLists } from "./lists/lists"
import { dayModel, gridWindow, viewDays, weekColumns, type DayModel, type ViewMode } from "./model"
import { OwnerSwitch } from "./owner-switch"
import { ReadState } from "./read-state"
import { OverCapacity, SyncStatus } from "./status"
import { addDays, spanLabel } from "./time"
import { useCalendar, useCalendarOwner, useCalendarWrite, useToday } from "./use-calendar"
import { ViewSwitch } from "./view-switch"

const PX_PER_HOUR = 48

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

function Controls({ anchor, mode, today }: { anchor: string; mode: ViewMode; today: string }) {
  const { owner, options } = useCalendarOwner()
  const { zone } = useToday()
  const step = mode === "day" ? 1 : 7
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="ghost" size="icon" aria-label={mode === "day" ? "Previous day" : "Previous week"} onClick={() => setCalendarUi({ anchor: addDays(anchor, -step) })}><ChevronLeft aria-hidden /></Button>
      <Button variant="ghost" size="icon" aria-label={mode === "day" ? "Next day" : "Next week"} onClick={() => setCalendarUi({ anchor: addDays(anchor, step) })}><ChevronRight aria-hidden /></Button>
      <Button variant="secondary" onClick={() => setCalendarUi({ anchor: undefined })}>Today</Button>
      <ViewSwitch value={mode} onChange={(next) => setCalendarUi({ mode: next })} />
      <span className="flex-1" />
      <OwnerSwitch owner={owner} options={options} />
      <Replan owner={owner} />
      <AddMenu day={anchor < today ? today : anchor} owner={owner} zone={zone} sheet={false} />
    </div>
  )
}

function Body({ data, days, columns, owner, withLists }: {
  data: CalendarWire
  days: DayModel[]
  columns: DayModel[]
  owner: string | undefined
  withLists: boolean
}) {
  const { zone, now } = useToday()
  const { drop, error } = useDrop(owner, zone)
  return (
    <>
      <SyncStatus sync={data.sync} />
      <ChangesBanner changes={data.changedSinceSeen} lastRun={data.lastRun} owner={owner} sheet={false} />
      <OverCapacity days={days} owner={owner} />
      {error && <p role="alert" className="text-[12.5px] text-[var(--system-red)]">{error}</p>}
      <div className="min-w-0 rounded-[var(--radius-lg)] bg-surface-secondary p-1">
        <TimeGrid days={columns} window={gridWindow(columns, data.schedules)} pxPerHour={PX_PER_HOUR} zone={zone} now={now} header data={data} owner={owner} sheet={false} focusable onDrop={drop} />
      </div>
      {withLists && (
        <div className="grid items-start gap-3 md:grid-cols-3">
          <CalendarLists data={data} owner={owner} sheet={false} />
        </div>
      )}
    </>
  )
}

/** The calendar on a wide screen: the week or day grid. `withLists` for a shell with no Calendar sidebar. */
export function DesktopCalendar({ withLists }: { withLists: boolean }) {
  const { today, zone } = useToday()
  const ui = useCalendarUi()
  const { owner } = useCalendarOwner()
  const anchor = ui.anchor ?? today
  const dates = viewDays(ui.mode, anchor)
  const read = useCalendar(owner, anchor)
  const days = read.data ? dates.map((day) => dayModel(read.data, day, zone, today)) : []
  const columns = read.data && ui.mode === "week" ? weekColumns(days, read.data.schedules) : days
  const title = (
    <div className="flex items-baseline gap-3">
      <h1 className="text-[length:var(--text-title2)]">Calendar</h1>
      <span className="text-[length:var(--text-subheadline)] font-normal tracking-normal text-[var(--text-secondary)]">{spanLabel(dates[0]!, dates[dates.length - 1]!)}</span>
    </div>
  )
  const header = <LargeTitleHeader title={title} bodyGap={false} />
  return (
    <PageScaffold contentWidth="1400px" scrollLabel="Calendar" header={header}>
      <div className="flex min-w-0 flex-col gap-2 pb-4">
        <Controls anchor={anchor} mode={ui.mode} today={today} />
        {read.data
          ? <Body data={read.data} days={days} columns={columns} owner={owner} withLists={withLists} />
          : <ReadState failed={read.isError} error={read.error} onRetry={() => void read.refetch()} />}
      </div>
    </PageScaffold>
  )
}
