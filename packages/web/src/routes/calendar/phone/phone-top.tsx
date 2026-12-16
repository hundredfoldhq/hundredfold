import { useState } from "react"
import type { CalendarWire } from "@/lib/calendar-api"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Moon } from "@/components/ui/icon"
import { setCalendarUi } from "../calendar-store"
import { PhoneAdd } from "../editors/add-menu"
import { BusyEditor } from "../editors/busy-editor"
import { useDayChanges } from "../editors/day-menu"
import type { DragSpec, DropTarget } from "../grid/drag"
import { isDayOff, type DayModel, type ViewMode } from "../model"
import { StatusButton } from "../runs/status-button"
import { addDays, addMonths, dayFull, dayMonth, monthLong, spanParts, weekdayLong, weekdayShort } from "../time"
import { useCalendarOwner, useToday } from "../use-calendar"
import { VIEWS } from "../view-switch"

/** What the view is of, in the largest type on the screen, and the rest of its date under it. */
function headingOf(view: ViewMode, day: DayModel, week: DayModel[]): { title: string; under: string } {
  const off = isDayOff(day) ? ", day off" : ""
  if (view === "month") return { title: monthLong(day.day), under: day.day.slice(0, 4) }
  if (view === "week") {
    const { days } = spanParts(week[0]!.day, week[week.length - 1]!.day)
    return { title: week[0]!.isToday ? "This week" : `From ${dayMonth(week[0]!.day)}`, under: days }
  }
  return day.isToday ? { title: "Today", under: `${dayFull(day.day)}${off}` } : { title: weekdayLong(day.day), under: `${dayFull(day.day).replace(/^\S+ /, "")}${off}` }
}

/** About what the line holds before it is cut, in letters. */
const LINE = 31

/** Today's name in full, or as much of it as leaves room for what the scheduler says. */
function subtitle(under: string, label: string, day: DayModel): string {
  const state = label.startsWith("Google") ? label : label.charAt(0).toLowerCase() + label.slice(1)
  const shortest = `${weekdayShort(day.day)} ${dayMonth(day.day)}`
  const shorter = [under, under.replace(weekdayLong(day.day), weekdayShort(day.day))]
  const date = day.isToday ? shorter.find((words) => words.length + state.length + 2 <= LINE) ?? shortest : under
  return `${date}, ${state}`
}

const MINE = "default"

/** What a swipe does, for whoever does not swipe: a month at a time in Month, and a week in the others. */
function Steps({ view, day }: { view: ViewMode; day: string }) {
  const month = view === "month"
  const step = (by: 1 | -1) => setCalendarUi({ anchor: month ? addMonths(day, by) : addDays(day, 7 * by) })
  const what = month ? "month" : "week"
  return (
    <>
      <DropdownMenuItem className="min-h-11" onClick={() => step(-1)}><ChevronLeft aria-hidden />Previous {what}</DropdownMenuItem>
      <DropdownMenuItem className="min-h-11" onClick={() => step(1)}><ChevronRight aria-hidden />Next {what}</DropdownMenuItem>
    </>
  )
}

/** The view, the day's own hours, whose calendar it is, and the way back to today: what the phone has no row for. */
function ViewMenu({ view, onView, day, owner }: { view: ViewMode; onView: (view: ViewMode) => void; day: DayModel; owner: string | undefined }) {
  const [editing, setEditing] = useState(false)
  const off = day.timeOff[0]
  const { options } = useCalendarOwner()
  const { items, after } = useDayChanges(day, owner, true)
  const current = VIEWS.find((one) => one.id === view)!.label
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`View: ${current}`} className="cal-bt cal-bt--soft cal-bt--44">{current}<ChevronDown size={12} aria-hidden /></button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup value={view} onValueChange={(next) => onView(next as ViewMode)}>
            {VIEWS.map((one) => <DropdownMenuRadioItem key={one.id} value={one.id} className="min-h-11">{one.label}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="min-h-11" disabled={day.isToday} onClick={() => setCalendarUi({ anchor: undefined })}><CalendarDays aria-hidden />Go to today</DropdownMenuItem>
          <Steps view={view} day={day.day} />
          {view === "day" && off && <DropdownMenuItem className="min-h-11" onClick={() => setEditing(true)}><Moon aria-hidden />Edit days off</DropdownMenuItem>}
          {view === "day" && items}
          {options.length > 1 && <DropdownMenuSeparator />}
          {options.length > 1 && (
            <DropdownMenuRadioGroup value={owner ?? MINE} onValueChange={(next) => setCalendarUi({ owner: next === MINE ? undefined : next, focusBlock: undefined })}>
              {options.map((option) => <DropdownMenuRadioItem key={option.value ?? MINE} value={option.value ?? MINE} className="min-h-11">{option.label}&apos;s calendar</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {after}
      {editing && off && <BusyEditor busy={off} owner={owner} zone={day.calendarZone} sheet onClose={() => setEditing(false)} />}
    </>
  )
}

interface TopProps {
  view: ViewMode
  onView: (view: ViewMode) => void
  day: DayModel
  week: DayModel[]
  /** Undefined until the calendar has been read. */
  data: CalendarWire | undefined
  owner: string | undefined
  onDrop: (spec: DragSpec, target: DropTarget) => void
}

/** The top of the phone's calendar. The line under its name also says how the scheduler stands, and opens the rest of it. */
export function PhoneTop({ view, onView, day, week, data, owner, onDrop }: TopProps) {
  const { zone } = useToday()
  const { title, under } = headingOf(view, day, week)
  return (
    <header className="cal-ph__top">
      <div>
        <h1>{title}</h1>
        {data ? (
          <StatusButton
            data={data} owner={owner} days={view === "week" ? week : [day]} sheet
            face={({ label, tone }) => (
              <button type="button" data-testid="scheduler-status" aria-label={`${under}. Scheduler: ${label}`} data-warn={tone === "warn" ? "" : undefined} className="cal-ph__state"><span className="cal-ph__sub">{subtitle(under, label, day)}</span></button>
            )}
          />
        ) : <p className="cal-ph__sub">{under}</p>}
      </div>
      <ViewMenu view={view} onView={onView} day={day} owner={owner} />
      <PhoneAdd
        day={day.day} owner={owner} zone={zone} calendarZone={data?.timeZone ?? zone}
        onTodo={(todoId, slot) => {
          const length = slot.end - slot.start
          onDrop({ kind: "place", id: todoId, todoId, title: "", length, grab: 0 }, { day: slot.day, minute: slot.start, length })
        }}
      />
    </header>
  )
}
