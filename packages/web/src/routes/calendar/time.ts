import { CalendarDate, CalendarDateTime, getDayOfWeek, parseAbsolute, parseDate, toCalendarDate, toZoned } from "@internationalized/date"
import type { Weekday } from "@/lib/calendar-api"

/* The calendar's date arithmetic. A `day` is `YYYY-MM-DD`; a `minute` is minutes after that day's midnight in
 * the zone it was read in. Instants are ISO strings with a zone, as the gateway sends and takes them. */

export const DAY_MIN = 24 * 60

const WEEKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]

export const addDays = (day: string, amount: number): string => parseDate(day).add({ days: amount }).toString()

export function daysBetween(from: string, to: string): number {
  return parseDate(to).compare(parseDate(from))
}

/** The first of the month `day` is in. */
export const monthStart = (day: string): string => parseDate(day).set({ day: 1 }).toString()

/** The first of the month `amount` months from the one `day` is in. */
export const addMonths = (day: string, amount: number): string => parseDate(monthStart(day)).add({ months: amount }).toString()

export const daysInMonth = (day: string): number => daysBetween(monthStart(day), addMonths(day, 1))

/** The Monday on or before `day`. */
export const mondayOf = (day: string): string => addDays(day, -getDayOfWeek(parseDate(day), "en-GB", "mon"))

export const weekdayKey = (day: string): Weekday => WEEKDAYS[getDayOfWeek(parseDate(day), "en-GB", "mon")]!

/** The same instant is read again and again (an item is looked at for every day near it), and reading one costs more than anything else a
 *  day's list does; so what a zone read is kept, up to a limit, and the rest let go all at once. */
const READ = new Map<string, { day: string; minute: number }>()
const READ_LIMIT = 20_000

/** The day and minute of day `zone` reads at an instant. */
export function zoned(instant: string | number, zone: string): { day: string; minute: number } {
  const key = `${zone}|${instant}`
  const kept = READ.get(key)
  if (kept) return kept
  const iso = new Date(instant).toISOString()
  const at = parseAbsolute(iso, zone)
  const read = { day: toCalendarDate(at).toString(), minute: at.hour * 60 + at.minute }
  if (READ.size >= READ_LIMIT) READ.clear()
  READ.set(key, read)
  return read
}

export const todayIn = (zone: string, now: number): string => zoned(now, zone).day

/** The instant a day's wall-clock minute is in `zone`; minute 1440 is the next midnight. A minute a clock change
 *  skips moves on, and one it repeats takes the first, as the gateway reads them. */
export function instantAt(day: string, minute: number, zone: string): string {
  const date: CalendarDate = parseDate(day).add({ days: Math.floor(minute / DAY_MIN) })
  const inDay = ((minute % DAY_MIN) + DAY_MIN) % DAY_MIN
  const local = new CalendarDateTime(date.year, date.month, date.day, Math.floor(inDay / 60), inDay % 60)
  return toZoned(local, zone, "compatible").toDate().toISOString()
}

/** `07:00`; 1440 reads as `24:00`, which is how a day's end is written. */
export function clock(minute: number): string {
  const hours = Math.floor(minute / 60)
  return `${String(hours).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`
}

/** `09:30` as minutes, or undefined for anything else. */
export function minuteOf(text: string): number | undefined {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim())
  if (!match) return undefined
  const minute = Number(match[1]) * 60 + Number(match[2])
  return minute <= DAY_MIN ? minute : undefined
}

export const clockRange = (start: number, end: number): string => `${clock(start)}–${clock(end)}`

/** Making a formatter costs far more than using one, and a list of half a year says a date on every line: each kind is made once. */
const FORMATTERS = new Map<string, Intl.DateTimeFormat>()

function formatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options)
  let made = FORMATTERS.get(key)
  if (!made) {
    made = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options })
    FORMATTERS.set(key, made)
  }
  return made
}

const SAID = new Map<string, string>()
const SAID_LIMIT = 5_000

/** A day said one way, kept: the same few hundred are said on every render of a list that is half a year long. */
const format = (day: string, options: Intl.DateTimeFormatOptions): string => {
  const key = `${day}|${JSON.stringify(options)}`
  const kept = SAID.get(key)
  if (kept !== undefined) return kept
  const said = formatter(options).format(new Date(`${day}T00:00:00Z`))
  if (SAID.size >= SAID_LIMIT) SAID.clear()
  SAID.set(key, said)
  return said
}

/** `Fri` */
export const weekdayShort = (day: string): string => format(day, { weekday: "short" })
/** `13` */
export const dayNumber = (day: string): string => format(day, { day: "numeric" })
/** `Fri 13` */
export const dayShort = (day: string): string => `${weekdayShort(day)} ${dayNumber(day)}`
/** `Friday 13 Dec` */
export const dayLong = (day: string): string => `${format(day, { weekday: "long" })} ${format(day, { day: "numeric", month: "short" })}`
/** `13 Dec` */
export const dayMonth = (day: string): string => format(day, { day: "numeric", month: "short" })

/** `December 2026` */
export const monthLabel = (day: string): string => format(day, { month: "long", year: "numeric" })

const month = (day: string): string => format(day, { month: "long" })
const year = (day: string): string => day.slice(0, 4)

/** A view's heading, its year apart: `13 – 19 December`, `30 November – 6 December`, one day, or with no last day a month. */
export function spanParts(first: string, last?: string): { days: string; year: string } {
  if (last === undefined) return { days: month(first), year: year(first) }
  if (first === last) return { days: format(first, { weekday: "long", day: "numeric", month: "long" }).replace(",", ""), year: year(first) }
  const from = first.slice(0, 7) === last.slice(0, 7) ? dayNumber(first) : `${dayNumber(first)} ${month(first)}`
  return { days: `${from} – ${dayNumber(last)} ${month(last)}`, year: year(last) }
}

/** `Friday 13 December`, or with no month for a day read beside others. */
export const dayFull = (day: string): string => `${format(day, { weekday: "long" })} ${format(day, { day: "numeric", month: "long" })}`
export const weekdayLong = (day: string): string => format(day, { weekday: "long" })
export const monthLong = month
/** `Dec` */
export const monthShort = (day: string): string => format(day, { month: "short" })

/** A day something is due: `Tue 17`, or `Tue 17 Dec 2028` once the year is not this one in `zone`, the reader's. */
export const dueDay = (day: string, zone: string, now: number = Date.now()): string =>
  (year(day) === year(todayIn(zone, now)) ? dayShort(day) : `${dayShort(day)} ${monthShort(day)} ${year(day)}`)

/** `Tue 17`, or `Tue 17, 16:00` for a deadline with a time. */
export function dueLabel(dueAt: string, dateOnly: boolean, zone: string, now: number = Date.now()): string {
  if (dateOnly) return dueDay(dueAt.slice(0, 10), zone, now)
  const at = zoned(dueAt, zone)
  return `${dueDay(at.day, zone, now)}, ${clock(at.minute)}`
}
