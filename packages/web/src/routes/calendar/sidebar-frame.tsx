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
import { addDays, dayFull, DAY_MIN, zoned } from "./time"
import { useToday } from "./use-calendar"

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

/** The day's name, which `pick` makes the way to choose another, whether it is a day off, and a step to either side. */
export function SideDay({ day, onSelect, pick, off }: { day: string; onSelect?: (day: string) => void; pick?: ReactNode; off?: ReactNode }) {
  return (
    <div className="cal-side__day">
      {pick ?? <button type="button" disabled>{dayFull(day)}<ChevronDown size={12} aria-hidden /></button>}
      <span className="cal-grow">{off}</span>
      <button type="button" className="cal-bt cal-bt--quiet cal-bt--sm cal-bt--icon" aria-label="Previous day" onClick={() => onSelect?.(addDays(day, -1))}><ChevronLeft size={16} aria-hidden /></button>
      <button type="button" className="cal-bt cal-bt--quiet cal-bt--sm cal-bt--icon" aria-label="Next day" onClick={() => onSelect?.(addDays(day, 1))}><ChevronRight size={16} aria-hidden /></button>
    </div>
  )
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

/** The sidebar until its own code has come. */
export function SidebarFrame() {
  const at = useToday()
  return (
    <div className="contents" data-testid="sidebar-frame">
      <SideTop />
      <SideDay day={at.today} />
      <DayStrip days={weekOf(at.today, at.today).map((day) => ({ day, isToday: day === at.today }))} selected={at.today} />
      <BareHours {...at} />
      <ListRowsFrame />
    </div>
  )
}
