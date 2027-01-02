import { useRef } from "react"
import type { CalendarWire } from "@/lib/calendar-api"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Moon, Search, SquarePen } from "@/components/ui/icon"
import { runCommand, useAvailableCommands } from "@/lib/commands"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { agendaStep } from "../agenda/pages"
import { PhoneAdd } from "../editors/add-menu"
import { BusyEditor } from "../editors/busy-editor"
import { useDayChanges } from "../editors/day-menu"
import { useEditor } from "../editors/editor-host"
import type { DragSpec, DropTarget } from "../grid/drag"
import { busyName, DAYS_OFF, offName, offSpoken } from "../labels"
import { isDayOff, type DayModel } from "../model"
import { StatusButton } from "../runs/status-button"
import { addDays, addMonths, dayFull, dayMonth, monthLong, weekdayLong, weekdayShort } from "../time"
import { useCalendarOwner, useToday } from "../use-calendar"
import { NARROW_VIEWS, type NarrowView } from "../view-switch"
import { usePhoneScreen } from "@/components/phone-stack/phone-screen"

interface Heading {
  title: string
  /** What is under it, in full. */
  under: string
  /** The same as it may be drawn, the fullest first. */
  faces: string[]
}

/** The date under a day's name, and what it is called when it is a day off. Today's has its weekday, which the name does not say. */
function dayUnder(day: DayModel): Pick<Heading, "under" | "faces"> {
  const full = dayFull(day.day)
  const dates = day.isToday ? [full, full.replace(weekdayLong(day.day), weekdayShort(day.day)), `${weekdayShort(day.day)} ${dayMonth(day.day)}`] : [full.replace(/^\S+ /, ""), dayMonth(day.day)]
  if (!isDayOff(day)) return { under: dates[0]!, faces: dates }
  const name = offName(day.timeOff)
  const spoken = offSpoken(name)
  const words = spoken === "day off" ? ["day off"] : [name!, "day off"]
  // The row of days says the date as well, so it is the first to go.
  return { under: `${dates[0]}, ${spoken}`, faces: [...words.flatMap((off) => dates.map((date) => `${date}, ${off}`)), "Day off"] }
}

/** What the view is of, in the largest type on the screen, and the rest of its date under it. The Agenda is of the month of the day at the top of it. */
function headingOf(view: NarrowView, day: DayModel, top: string): Heading {
  const of = (title: string, under: string): Heading => ({ title, under, faces: [under] })
  if (view === "month") return of(monthLong(day.day), day.day.slice(0, 4))
  if (view === "agenda") return of(monthLong(top), top.slice(0, 4))
  return { title: day.isToday ? "Today" : weekdayLong(day.day), ...dayUnder(day) }
}

/** About what the line holds before it is cut, in letters. */
const LINE = 29

/** The date as fully as leaves room for what the scheduler says. */
function subtitle(faces: readonly string[], label: string): string {
  const state = label.startsWith("Google") ? label : label.charAt(0).toLowerCase() + label.slice(1)
  const date = faces.find((words) => words.length + state.length + 2 <= LINE) ?? faces[faces.length - 1]
  return `${date}, ${state}`
}

const MINE = "default"

/** What a swipe does, for whoever does not swipe: a month at a time in Month, and a week in the others. The Agenda's go from the day at the top of
 *  it, and Previous stops at today, where the list begins. */
function Steps({ view, day, today }: { view: NarrowView; day: string; today: string }) {
  const month = view === "month"
  const agenda = view === "agenda"
  const step = (by: 1 | -1) => setCalendarUi(agenda ? agendaStep(day, by, today) : { anchor: month ? addMonths(day, by) : addDays(day, 7 * by) })
  const what = month ? "month" : "week"
  return (
    <>
      <DropdownMenuItem className="min-h-11" disabled={agenda && day <= today} onClick={() => step(-1)}><ChevronLeft aria-hidden />Previous {what}</DropdownMenuItem>
      <DropdownMenuItem className="min-h-11" onClick={() => step(1)}><ChevronRight aria-hidden />Next {what}</DropdownMenuItem>
    </>
  )
}

/** What the page's own bar offers over any other tab, which stands down over this one: a chat, and the search. */
const BAR = [{ id: "new-chat", label: "New chat", Icon: SquarePen }, { id: "quick-open", label: "Search…", Icon: Search }] as const

function BarItems() {
  const available = useAvailableCommands()
  const items = BAR.filter(({ id }) => available.some(({ meta }) => meta.id === id))
  if (items.length === 0) return null
  return (
    <>
      <DropdownMenuSeparator />
      {items.map(({ id, label, Icon }) => <DropdownMenuItem key={id} className="min-h-11" onClick={() => void runCommand(id)}><Icon aria-hidden />{label}</DropdownMenuItem>)}
    </>
  )
}

/** The view, the day's own hours, whose calendar it is, and the way back to today: what the phone has no row for. */
function ViewMenu({ view, onView, day, top, owner }: { view: NarrowView; onView: (view: NarrowView) => void; day: DayModel; top: string; owner: string | undefined }) {
  const button = useRef<HTMLButtonElement>(null)
  const editor = useEditor(button)
  const off = day.timeOff[0]
  const { options } = useCalendarOwner()
  const { items, after } = useDayChanges(day, owner, true, button)
  const { today } = useToday()
  const current = NARROW_VIEWS.find((one) => one.id === view)!.label
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button ref={button} type="button" aria-label={`View: ${current}`} className="cal-bt cal-bt--soft cal-bt--44">{current}<ChevronDown size={12} aria-hidden /></button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup value={view} onValueChange={(next) => onView(next as NarrowView)}>
            {NARROW_VIEWS.map((one) => <DropdownMenuRadioItem key={one.id} value={one.id} className="min-h-11">{one.label}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="min-h-11" disabled={view !== "agenda" && day.isToday} onClick={() => setCalendarUi({ anchor: undefined })}><CalendarDays aria-hidden />Go to today</DropdownMenuItem>
          <Steps view={view} day={view === "agenda" ? top : day.day} today={today} />
          {view === "day" && off && <DropdownMenuItem className="min-h-11" onClick={() => editor.open((close) => <BusyEditor busy={off} owner={owner} zone={day.calendarZone} sheet onClose={close} />)}><Moon aria-hidden />Edit days off{busyName(off) !== DAYS_OFF && `: ${busyName(off)}`}</DropdownMenuItem>}
          {view === "day" && items}
          {options.length > 1 && <DropdownMenuSeparator />}
          {options.length > 1 && (
            <DropdownMenuRadioGroup value={owner ?? MINE} onValueChange={(next) => setCalendarUi({ owner: next === MINE ? undefined : next, focusBlock: undefined })}>
              {options.map((option) => <DropdownMenuRadioItem key={option.value ?? MINE} value={option.value ?? MINE} className="min-h-11">{option.label}&apos;s calendar</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          )}
          <BarItems />
        </DropdownMenuContent>
      </DropdownMenu>
      {after}
    </>
  )
}

interface TopProps {
  view: NarrowView
  onView: (view: NarrowView) => void
  day: DayModel
  /** Undefined until the calendar has been read. */
  data: CalendarWire | undefined
  owner: string | undefined
  onDrop: (spec: DragSpec, target: DropTarget) => void
}

/** The calendar heads itself, so a calendar pushed on the phone's stack draws its back control in its own top. */
function ScreenBack() {
  const screen = usePhoneScreen()
  if (!screen || screen.depth === 0) return null
  return (
    <button type="button" data-phone-back aria-label={`Back to ${screen.backLabel}`} onClick={screen.back} className="cal-bt cal-bt--quiet cal-bt--icon cal-bt--44 -ml-2 flex-none">
      <ChevronLeft size={22} aria-hidden />
    </button>
  )
}

/** The top of the phone's calendar. The line under its name also says how the scheduler stands, and opens the rest of it. */
export function PhoneTop({ view, onView, day, data, owner, onDrop }: TopProps) {
  const { zone, today } = useToday()
  const top = useCalendarUi().listTop ?? today
  const { title, under, faces } = headingOf(view, day, top)
  return (
    <header className="cal-ph__top">
      <ScreenBack />
      <div>
        <h1>{title}</h1>
        {data ? (
          <StatusButton
            data={data} owner={owner} days={[day]} sheet
            face={({ label, tone }) => (
              <button type="button" data-testid="scheduler-status" aria-label={`${under}. Scheduler: ${label}`} data-warn={tone === "warn" ? "" : undefined} className="cal-ph__state"><span className="cal-ph__sub">{subtitle(faces, label)}</span></button>
            )}
          />
        ) : <p className="cal-ph__sub">{under}</p>}
      </div>
      <ViewMenu view={view} onView={onView} day={day} top={top} owner={owner} />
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
