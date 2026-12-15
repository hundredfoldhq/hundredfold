import { useState } from "react"
import { atIn, dayIn, formatClock, nextStep, pad2, parseClock, scheduleRefusal, stepClock } from "@/lib/schedule-time"

/* The date-time picker's logic, apart from how it looks: which month and day are showing, what the time row makes of
 * what is typed, and the instant that comes out. `date-time-picker.tsx` is the presentation over it, so a restyle of
 * the picker touches that file alone. */

export interface Ymd { y: number; m: number; d: number }
export interface View { year: number; month: number }

export function monthDays(year: number, month: number): Array<number | null> {
  const first = new Date(Date.UTC(year, month, 1))
  const lead = (first.getUTCDay() + 6) % 7 // Monday-first grid
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return [...Array.from({ length: lead }, () => null), ...Array.from({ length: count }, (_, i) => i + 1)]
}

/** The calendar is read in UTC for a date, in the person's `zone` for a date and time: a day pinned to a zone they are
 *  not in would name the wrong evening. */
export function partsOf(date: Date, zone: string): Ymd {
  const [y, m, d] = dayIn(date, zone).split("-").map(Number)
  return { y, m: m - 1, d }
}

/** `YYYY-MM-DD` for a day of the calendar. */
export const dayText = ({ y, m, d }: Ymd): string => `${String(y).padStart(4, "0")}-${pad2(m + 1)}-${pad2(d)}`

export const inMonth = (p: Ymd | null, view: View, day: number) => !!p && p.y === view.year && p.m === view.month && p.d === day

/** Which month is showing, and which day (with a time) is picked. With a time it opens on the chosen instant, or on the
 *  next step an hour out: the choice it is about to offer. */
export function useCalendar(value: string | null, time: boolean, clock: () => Date, zone: string) {
  const read = time ? zone : "UTC"
  const [initial] = useState<Date | null>(() => {
    if (value) return new Date(value)
    return time ? nextStep(new Date(clock().getTime() + 3_600_000)) : null
  })
  const [view, setView] = useState<View>(() => {
    const p = partsOf(initial ?? new Date(), read)
    return { year: p.y, month: p.m }
  })
  const [picked, setPicked] = useState<Ymd | null>(() => (time && initial ? partsOf(initial, zone) : null))
  const move = (delta: number) =>
    setView(({ year, month }) => {
      const next = new Date(Date.UTC(year, month + delta, 1))
      return { year: next.getUTCFullYear(), month: next.getUTCMonth() }
    })
  return { initial, view, move, picked, setPicked, current: value ? partsOf(new Date(value), read) : null }
}

/** The time row's text and what it makes of it: the instant it names with the picked day, and why that cannot be used. */
export function useTimeDraft(opts: { initial: Date | null; time: boolean; picked: Ymd | null; max: string | null; clock: () => Date; zone: string }) {
  const { initial, time, picked, max, clock, zone } = opts
  const [text, setText] = useState(() => (initial && time ? formatClock(initial, zone) : ""))
  const [invalid, setInvalid] = useState(false)
  const typed = parseClock(text)
  const chosen = time && picked && typed ? atIn(dayText(picked), `${pad2(typed.hour)}:${pad2(typed.minute)}`, zone) : null
  // The refusal is judged at render, and a picker can sit open past the minute it named: `recheck` judges the same instant against
  // the clock at confirm time, and holds its answer only for the instant it judged (a changed time starts clean).
  const [late, setLate] = useState<{ at: number; text: string } | null>(null)
  const current = chosen ? scheduleRefusal(chosen, clock(), max) : null
  const refusal = current ?? (chosen && late?.at === chosen.getTime() ? late.text : null)
  const recheck = (): string | null => {
    if (!chosen) return null
    const text = scheduleRefusal(chosen, clock(), max)
    if (text) setLate({ at: chosen.getTime(), text })
    return text
  }
  const set = (hour: number, minute: number) => {
    setText(`${pad2(hour)}:${pad2(minute)}`)
    setInvalid(false)
  }
  const step = (direction: 1 | -1) => {
    const from = typed ?? { hour: 9, minute: 0 }
    const next = stepClock(from.hour, from.minute, direction)
    set(next.hour, next.minute)
  }
  // Leaving the field with what was typed: a reading it understands is normalised to HH:MM, one it does not is flagged.
  const settle = () => {
    if (text.trim() === "") return
    if (typed) set(typed.hour, typed.minute)
    else setInvalid(true)
  }
  return { text, setText, invalid, setInvalid, step, settle, chosen, refusal, recheck }
}

export type TimeDraft = ReturnType<typeof useTimeDraft>
