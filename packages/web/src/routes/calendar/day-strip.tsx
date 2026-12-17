import { offSpoken } from "./labels"
import type { DueMark } from "./model"
import { dayLong, dayNumber, weekdayShort } from "./time"

/** A flag beside a date says something is due then, a triangle that it will be missed. */
export function DateMark({ mark }: { mark: DueMark }) {
  if (!mark) return null
  return (
    <svg className="cal-mark" data-late={mark === "late" ? "" : undefined} viewBox="0 0 10 10" aria-hidden>
      <path d={mark === "late" ? "M5 .8 9.8 9.4H.2z" : "M1.4.6h1.1v.5h6.3L7.2 3.6l1.6 2.5H2.5v3.5H1.4z"} />
    </svg>
  )
}

/** The same, in the date's spoken name. */
export const dueSpoken = (mark: DueMark): string => (mark === undefined ? "" : mark === "late" ? "something is due and will be missed" : "something is due")

export interface StripDay {
  day: string
  isToday: boolean
  /** Nothing is planned on it: a day off, or one with no working hours. */
  closed?: boolean
  off?: boolean
  /** What its day off is called, when it has a name. */
  offName?: string
  mark?: DueMark
}

/** Seven days to step between, as the sidebar and a phone have them over the hours. */
export function DayStrip({ days, selected, onSelect }: { days: StripDay[]; selected: string; onSelect?: (day: string) => void }) {
  return (
    <div role="group" aria-label="Day" className="cal-days">
      {days.map(({ day, isToday, closed, off, offName, mark }) => (
        <button
          key={day}
          type="button"
          aria-pressed={day === selected}
          aria-label={[dayLong(day), isToday && "today", off && offSpoken(offName), dueSpoken(mark)].filter(Boolean).join(", ")}
          data-today={isToday ? "" : undefined}
          data-closed={closed ? "" : undefined}
          onClick={() => onSelect?.(day)}
        >
          <small>{weekdayShort(day)}</small>
          <b>{dayNumber(day)}<DateMark mark={mark} /></b>
        </button>
      ))}
    </div>
  )
}
