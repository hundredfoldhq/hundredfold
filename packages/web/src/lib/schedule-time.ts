import { browserTimeZone, instantOf, todoDateValue, wallClockIn, type DatedTodo } from "./todo-dates"

/* Time-of-day helpers for the date-time picker and the "later" surfaces: pure functions over one time zone, so the
 * picker, its presets and the labels that name a scheduled time all agree. A scheduled time is always an ISO instant on
 * the wire; everything here is how a person reads and enters one. The zone is the browser's unless the surface gives the
 * person's own, as a Todo's does: its dates are all read in that one. */

/** The gateway refuses a scheduled time more than this far ahead. */
export const MAX_SCHEDULE_DAYS = 366
/** The minute grid the time row steps on. */
export const TIME_STEP_MINUTES = 15

const DAY_MS = 86_400_000

export interface SchedulePreset {
  id: "hour" | "evening" | "tomorrow" | "monday" | "midnight" | "1am"
  label: string
  at: Date
  /** The row's second line says which night it is (`Thu 17 Dec, 01:00`) rather than the bare clock. */
  night?: boolean
}

/** `YYYY-MM-DD` as whole days since 1970, and back: a day is a calendar day, whatever the zone. */
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00.000Z`) / DAY_MS
const dayPlus = (day: string, days: number): string => new Date((dayNumber(day) + days) * DAY_MS).toISOString().slice(0, 10)
const weekdayOf = (day: string): number => new Date(dayNumber(day) * DAY_MS).getUTCDay()

/** The day `zone` reads at an instant. */
export const dayIn = (date: Date, zone = browserTimeZone()): string => wallClockIn(date.getTime(), zone).day

/** The instant at which `zone`'s clock reads `time` on `day`. */
export const atIn = (day: string, time: string, zone = browserTimeZone()): Date => new Date(instantOf({ day, time }, zone))

export function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

/** `HH:MM`, 24-hour, as the time row shows and takes it. */
export function formatClock(date: Date, zone = browserTimeZone()): string {
  return wallClockIn(date.getTime(), zone).time
}

/** The next time `zone`'s clock reads `time` (`HH:MM`) that is still ahead of `now`: today's if it has not come, else tomorrow's.
 *  A reading that is exactly now has come. A reading a clock change skips lands where the gateway would put it (forward by the
 *  gap), and one it repeats is the first of the two. */
export function nextClockTime(now: Date, time: string, zone = browserTimeZone()): Date {
  const today = dayIn(now, zone)
  const first = atIn(today, time, zone)
  return first.getTime() > now.getTime() ? first : atIn(dayPlus(today, 1), time, zone)
}

const WEEKDAY_SHORT = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" })
const DAY_MONTH = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })

/** A night preset's second line: the day and the clock it lands on in `zone`, `Thu 17 Dec, 01:00`. */
export function formatNight(at: Date, zone = browserTimeZone()): string {
  const { day, time } = wallClockIn(at.getTime(), zone)
  const date = new Date(dayNumber(day) * DAY_MS)
  return `${WEEKDAY_SHORT.format(date)} ${DAY_MONTH.format(date)}, ${time}`
}

/** The quick choices: In 1 hour, This evening 18:00 (gone from 17:00 on), Tomorrow 09:00, Monday 09:00 (gone when Monday
 *  is tomorrow, which the row above already says), then the two overnight ones, Midnight and 1am, each the next such time. */
export function schedulePresets(now: Date, zone = browserTimeZone()): SchedulePreset[] {
  const today = wallClockIn(now.getTime(), zone)
  const presets: SchedulePreset[] = [
    { id: "hour", label: "In 1 hour", at: new Date(Math.floor(now.getTime() / 60_000) * 60_000 + 3_600_000) },
  ]
  if (today.time < "17:00") presets.push({ id: "evening", label: "This evening 18:00", at: atIn(today.day, "18:00", zone) })
  presets.push({ id: "tomorrow", label: "Tomorrow 09:00", at: atIn(dayPlus(today.day, 1), "09:00", zone) })
  const untilMonday = ((8 - weekdayOf(today.day)) % 7) || 7 // days to the next Monday, never today
  if (untilMonday > 1) presets.push({ id: "monday", label: "Monday 09:00", at: atIn(dayPlus(today.day, untilMonday), "09:00", zone) })
  presets.push({ id: "midnight", label: "Midnight", at: nextClockTime(now, "00:00", zone), night: true })
  presets.push({ id: "1am", label: "1am", at: nextClockTime(now, "01:00", zone), night: true })
  return presets
}

/** The next step on the grid after `date`, at least a minute ahead: where a picker opens with nothing chosen. */
export function nextStep(date: Date, stepMinutes = TIME_STEP_MINUTES): Date {
  const step = stepMinutes * 60_000
  const base = Math.floor(date.getTime() / 60_000) * 60_000 + 60_000
  return new Date(Math.ceil(base / step) * step)
}

/** Reads what a person types into the time row: `9`, `930`, `9:30`, `09:30`, `9.30`, `9:30pm`. Null when it is not a time. */
export function parseClock(text: string): { hour: number; minute: number } | null {
  const match = /^\s*(\d{1,2})(?:[:.]?(\d{2}))?\s*([ap]m?)?\s*$/i.exec(text)
  if (!match) return null
  let hour = Number(match[1])
  const minute = match[2] === undefined ? 0 : Number(match[2])
  const meridiem = match[3]?.toLowerCase()
  if (meridiem) {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (meridiem.startsWith("p") ? 12 : 0)
  }
  if (hour > 23 || minute > 59) return null
  return { hour, minute }
}

/** Moves a clock reading by whole steps, wrapping inside the day. */
export function stepClock(hour: number, minute: number, direction: 1 | -1, stepMinutes = TIME_STEP_MINUTES): { hour: number; minute: number } {
  const day = 24 * 60
  const total = hour * 60 + minute
  // From off the grid a step lands on the next grid line in that direction, not a whole step away.
  const onGrid = total % stepMinutes === 0
  const next = direction === 1
    ? (onGrid ? total + stepMinutes : Math.ceil(total / stepMinutes) * stepMinutes)
    : (onGrid ? total - stepMinutes : Math.floor(total / stepMinutes) * stepMinutes)
  const wrapped = ((next % day) + day) % day
  return { hour: Math.floor(wrapped / 60), minute: wrapped % 60 }
}

const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" })
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
const MONTH_DAY_YEAR = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })

/** A day as a person says it on `today`: `Today`, `Tomorrow`, `Mon` within the week, `Dec 20` beyond it, with the year once it
 *  is not this one. */
function formatDayFrom(day: string, today: string): string {
  const days = dayNumber(day) - dayNumber(today)
  if (days === 0) return "Today"
  if (days === 1) return "Tomorrow"
  const date = new Date(dayNumber(day) * DAY_MS)
  if (days > 1 && days < 7) return WEEKDAY.format(date)
  return (day.slice(0, 4) === today.slice(0, 4) ? MONTH_DAY : MONTH_DAY_YEAR).format(date)
}

/** A scheduled time as a person says it: `Today 18:00`, `Tomorrow 09:00`, `Mon 09:00` within the week, `Dec 20, 09:00`
 *  beyond it, with the year once it is not this one. */
export function formatWhen(iso: string, now: Date = new Date(), zone = browserTimeZone()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const { day, time } = wallClockIn(at.getTime(), zone)
  const said = formatDayFrom(day, dayIn(now, zone))
  return /\d/.test(said) ? `${said}, ${time}` : `${said} ${time}`
}

const FULL = { weekday: "short", month: "short", day: "numeric", year: "numeric" } as const

/** A scheduled time in full, for a tooltip or an accessible name: `Mon, Dec 16, 2026, 09:00`. */
export function formatFullWhen(iso: string, zone = browserTimeZone()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  return new Intl.DateTimeFormat("en-US", { ...FULL, hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone }).format(at)
}

/** The day an armed Todo starts on when its start date is a whole day: the day itself, the same in every zone. */
function wholeStartDay(item: DatedTodo): string | undefined {
  return item.startAt && item.startDateOnly ? todoDateValue(item.startAt, true, "UTC")?.day : undefined
}

/** When an armed Todo is dispatched, as a person says it: `Mon 09:00`, or `Mon` when it starts on a whole day. */
export function formatDispatch(item: DatedTodo, at: string, zone: string, now: Date = new Date()): string {
  const day = wholeStartDay(item)
  return day ? formatDayFrom(day, dayIn(now, zone)) : formatWhen(at, now, zone)
}

/** The same in full: `Mon, Dec 16, 2026, 09:00`, or `Mon, Dec 16, 2026`. */
export function formatFullDispatch(item: DatedTodo, at: string, zone: string): string {
  const day = wholeStartDay(item)
  return day ? new Intl.DateTimeFormat("en-US", { ...FULL, timeZone: "UTC" }).format(dayNumber(day) * DAY_MS) : formatFullWhen(at, zone)
}

/** The chip's words for a scheduled dispatch, from `formatDispatch`'s: `Starts Mon 09:00`, `Starts today 18:00` (the day word
 *  reads as prose after "Starts"). */
export const startsWords = (when: string): string => `Starts ${when.replace(/^(Today|Tomorrow)/, (word) => word.toLowerCase())}`

/** Why `at` cannot be scheduled, or null when it can. The gateway judges the same two limits. */
export function scheduleRefusal(at: Date, now: Date = new Date(), maxIso?: string | null): string | null {
  if (at.getTime() <= now.getTime()) return "That time has passed."
  if (at.getTime() > now.getTime() + MAX_SCHEDULE_DAYS * DAY_MS) return `Pick a time within ${MAX_SCHEDULE_DAYS} days.`
  if (maxIso) {
    const max = Date.parse(maxIso)
    if (Number.isFinite(max) && at.getTime() > max) return "That is after the due date."
  }
  return null
}
