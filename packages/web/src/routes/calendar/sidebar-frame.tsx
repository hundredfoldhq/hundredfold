import type { DragEvent, ReactNode } from "react"
import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { openTabFromLink } from "@/components/nav-surface"
import { dragRegionProps } from "@/components/shell/window-chrome/window-chrome"
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Plus } from "@/components/ui/icon"
import { CALENDAR_TAB_HREF } from "@/lib/todos-tab-entry"
import { CALENDAR_TAB_ID, CALENDAR_TAB_TITLE } from "@/routes/chat/layout/core-tab-ids"
import { clearPaneTabDrag, writePaneTabDrag } from "@/routes/chat/layout/pane-tab-dnd"
import "./calendar.css"
import { DayStrip } from "./day-strip"
import { HourNames, hoursStyle } from "./grid/hours-frame"
import { useHoursScroll } from "./grid/use-hours-scroll"
import { ListRowsFrame } from "./lists/list-names"
import { dayModel, HOUR_GUTTER_PX, unreadCalendar, weekOf } from "./model"
import { storedSideView } from "./sidebar-view"
import { dayFull, DAY_MIN, dayShort, monthLabel, monthShort, zoned } from "./time"
import { useToday } from "./use-calendar"
import { NARROW_VIEWS, type NarrowView } from "./view-switch"

/* The sidebar's frame: everything in it that needs no data, and none of the calendar's own code. It is drawn the moment the
 * section opens, and the sidebar that replaces it is laid out by the same parts, so that nothing moves (rule 13). */

export const SIDEBAR_PX_PER_HOUR = 56

/** What follows the pointer while View all is dragged: the tab it will be. */
function dragFace(event: DragEvent) {
  const face = document.createElement("div")
  face.textContent = CALENDAR_TAB_TITLE
  face.className = "cal-dragged"
  document.body.append(face)
  event.dataTransfer.setDragImage?.(face, 12, 14)
  setTimeout(() => face.remove())
}

/** Opens the calendar's tab, or brings it to the front. Dragged, it puts the tab where it is let go of, as a chat or a
 *  console is put there from its own list. */
function ViewAll() {
  const navigate = useNavigate()
  const [dragged, setDragged] = useState(false)
  return (
    <Link
      to={CALENDAR_TAB_HREF}
      aria-label="View all: open the Calendar tab"
      title="Open the Calendar tab, or drag it to a place in the tabs"
      draggable
      data-dragged={dragged ? "" : undefined}
      onDragStart={(event) => {
        // It comes from no strip: the group it names is nobody's, so every strip takes it as a tab moved in. Its link's
        // own address is cleared, or a composer it is let go over would take it as text.
        event.dataTransfer.clearData?.()
        writePaneTabDrag(event.dataTransfer, { groupId: "", tabId: CALENDAR_TAB_ID })
        dragFace(event)
        setDragged(true)
      }}
      onDragEnd={() => { clearPaneTabDrag(); setDragged(false) }}
      onClick={(event) => openTabFromLink(event, () => void navigate("/calendar"))}
      className="cal-bt cal-bt--soft"
    >
      <CalendarDays size={14} aria-hidden />
      View all
    </Link>
  )
}

/** The section's top row, as the other lists have one: on the desktop shell it steps over the window buttons and moves the window.
 *  The actions are one group so they wrap beneath the title together when the sidebar is narrow, as the chat list's do. */
export function SideTop({ add }: { add?: ReactNode }) {
  return (
    <header {...dragRegionProps()} data-window-top-row="" className="cal-side__top">
      <h2 {...dragRegionProps()}>Calendar</h2>
      <div className="cal-side__actions">
        <ViewAll />
        {add ?? <button type="button" disabled aria-label="Add to the calendar" className="cal-bt cal-bt--soft cal-bt--icon"><Plus size={16} aria-hidden /></button>}
      </div>
    </header>
  )
}

/** What the row under the title is named by: the day in Day, and the month in the others. A narrow sidebar has the short one. */
export function SideName({ view, day }: { view: NarrowView; day: string }) {
  const short = view === "day" ? `${dayShort(day)} ${monthShort(day)}` : `${monthShort(day)} ${day.slice(0, 4)}`
  return <><span className="cal-side__full">{sideName(view, day)}</span><span className="cal-side__short">{short}</span><ChevronDown size={12} aria-hidden /></>
}

export const sideName = (view: NarrowView, day: string): string => (view === "day" ? dayFull(day) : monthLabel(day))

const STEP: Record<NarrowView, string> = { day: "day", agenda: "week", month: "month" }

interface SideDayProps {
  view: NarrowView
  day: string
  /** A step to either side: a day, a week of the Agenda, or a month. */
  onStep?: (by: 1 | -1) => void
  /** The Agenda has nothing before today. */
  first?: boolean
  /** The name, as the way to choose another day. */
  pick?: ReactNode
  /** Whether the day is a day off. */
  off?: ReactNode
  /** The way to another view. */
  views?: ReactNode
}

/** The day's name, which view this is, and a step to either side. */
export function SideDay({ view, day, onStep, first, pick, off, views }: SideDayProps) {
  return (
    <div className="cal-side__day" data-view={view}>
      {pick ?? <button type="button" disabled aria-label={sideName(view, day)}><SideName view={view} day={day} /></button>}
      <span className="cal-grow">{off}</span>
      <div className="cal-side__go">
        {views ?? <button type="button" disabled className={VIEW_BUTTON}><ViewName view={view} /></button>}
        <button type="button" className="cal-bt cal-bt--quiet cal-bt--sm cal-bt--icon" aria-label={`Previous ${STEP[view]}`} disabled={first} onClick={() => onStep?.(-1)}><ChevronLeft size={16} aria-hidden /></button>
        <button type="button" className="cal-bt cal-bt--quiet cal-bt--sm cal-bt--icon" aria-label={`Next ${STEP[view]}`} onClick={() => onStep?.(1)}><ChevronRight size={16} aria-hidden /></button>
      </div>
    </div>
  )
}

export const VIEW_BUTTON = "cal-bt cal-bt--soft cal-bt--sm cal-side__view"

export function ViewName({ view }: { view: NarrowView }) {
  return <>{NARROW_VIEWS.find((one) => one.id === view)!.label}<ChevronDown size={12} aria-hidden /></>
}

/** Today's hours and the time it is, with nothing on them yet. */
function BareHours({ zone, today, now }: ReturnType<typeof useToday>) {
  const days = [dayModel(unreadCalendar(zone), today, zone, today)]
  const scroller = useHoursScroll({ days, now, zone, pxPerHour: SIDEBAR_PX_PER_HOUR, bare: true })
  return (
    <div className="cal-grid">
      <div ref={scroller} className="cal-scroll" tabIndex={0} role="region" aria-label="Hours, midnight to midnight">
        <div className="cal-hours" style={hoursStyle(`${HOUR_GUTTER_PX}px minmax(0, 1fr)`, SIDEBAR_PX_PER_HOUR, HOUR_GUTTER_PX)}>
          <HourNames now={now} zone={zone} today />
          <div className="cal-col"><div className="cal-now" style={{ top: `${(zoned(now, zone).minute / DAY_MIN) * 100}%` }} /></div>
        </div>
      </div>
    </div>
  )
}

/** The sidebar until its own code has come, in the view it will open in. */
export function SidebarFrame() {
  const at = useToday()
  const view = storedSideView()
  return (
    <div className="contents" data-testid="sidebar-frame">
      <SideTop />
      <SideDay view={view} day={at.today} first={view === "agenda"} />
      {view === "day" && <DayStrip days={weekOf(at.today, at.today).map((day) => ({ day, isToday: day === at.today }))} selected={at.today} />}
      {view === "day" ? <BareHours {...at} /> : <div className="cal-agw" aria-busy />}
      <ListRowsFrame />
    </div>
  )
}
