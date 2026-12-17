import { useRef, useState } from "react"
import type { BusyWire, DayLoadWire } from "@/lib/calendar-api"
import { Moon, TriangleAlert } from "@/components/ui/icon"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { setCalendarUi } from "../calendar-store"
import { BusyEditor } from "../editors/busy-editor"
import { EditorAnchorProvider } from "../editors/calendar-dialog"
import { DayMenu } from "../editors/day-menu"
import { DAYS_OFF, offName } from "../labels"
import { isDayOff, type DayModel } from "../model"
import { dayLong, dayNumber, weekdayShort } from "../time"

/** The time left in the working day, or how far work runs past it (FR-035): `2h free`, `15m over`. */
export function loadWords(load: DayLoadWire): { length: string; word: "over" | "free"; over: boolean; easy: boolean } {
  const spare = load.freeMin - load.plannedMin
  const over = load.level === "over"
  return { length: formatMinutes(Math.abs(spare)), word: over ? "over" : "free", over, easy: !over && spare >= 60 }
}

function Load({ load }: { load: DayLoadWire }) {
  const { length, word, over, easy } = loadWords(load)
  return (
    <span data-testid="day-load" className="cal-hd__load" data-over={over ? "" : undefined} data-easy={easy ? "" : undefined} title={`${length} ${word}, ${formatMinutes(load.plannedMin)} planned`}>
      {over && <TriangleAlert size={12} aria-hidden />}
      {over ? <><span>{length}</span> <span>{word}</span></> : <span>{length} {word}</span>}
    </span>
  )
}

/** A day off, which opens the Days off that make it one. What they are called stands over the word where all of it fits. */
export function DayOff({ timeOff, calendarZone, owner, sheet }: { timeOff: readonly BusyWire[]; calendarZone: string; owner: string | undefined; sheet: boolean }) {
  const [editing, setEditing] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const [busy] = timeOff
  const name = offName(timeOff)
  if (!busy) return <span className="cal-hd__load"><Moon size={12} aria-hidden /><span><span className="sr-only">Day </span>Off</span></span>
  return (
    <EditorAnchorProvider value={button}>
      <button ref={button} type="button" className="cal-hd__load" data-named={name === DAYS_OFF ? undefined : ""} aria-label={`Off: ${name}`} title={name} onClick={() => setEditing(true)}><Moon size={12} aria-hidden /><span>Off</span>{name !== DAYS_OFF && <span data-testid="off-name" className="cal-hd__name">{name}</span>}</button>
      {editing && <BusyEditor busy={busy} owner={owner} zone={calendarZone} sheet={sheet} onClose={() => setEditing(false)} />}
    </EditorAnchorProvider>
  )
}

/** A day's name, which opens the day, what is left of it, and its menu. */
export function DayHeader({ day, owner, sheet }: { day: DayModel; owner: string | undefined; sheet: boolean }) {
  return (
    <div className="cal-hd" data-today={day.isToday ? "" : undefined} data-testid={`day-header-${day.day}`}>
      <div className="cal-hd__row">
        <h2 className="flex">
          <button type="button" className="cal-hd__open" aria-label={`${dayLong(day.day)}${day.isToday ? ", today" : ""}. Open the day`} onClick={() => setCalendarUi({ anchor: day.day, mode: "day" })}>
            <span className="cal-hd__wd">{weekdayShort(day.day)}</span>
            <span className="cal-hd__n">{dayNumber(day.day)}</span>
          </button>
        </h2>
        {isDayOff(day)
          ? <DayOff timeOff={day.timeOff} calendarZone={day.calendarZone} owner={owner} sheet={sheet} />
          // A day with no working hours and nothing planned has no load to speak of.
          : day.load && day.load.freeMin + day.load.plannedMin > 0 && <Load load={day.load} />}
      </div>
      <div className="cal-hd__menu"><DayMenu day={day} owner={owner} sheet={sheet} /></div>
    </div>
  )
}
