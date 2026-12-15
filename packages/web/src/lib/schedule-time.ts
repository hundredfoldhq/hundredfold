/* Time-of-day helpers for the date-time picker and the "later" surfaces: pure functions over the viewer's local time
 * zone, so the picker, its presets and the labels that name a scheduled time all agree. A scheduled time is always an
 * ISO instant on the wire; everything here is how a person reads and enters one. */

/** The gateway refuses a scheduled time more than this far ahead. */
export const MAX_SCHEDULE_DAYS = 366
/** The minute grid the time row steps on. */
export const TIME_STEP_MINUTES = 15

const DAY_MS = 86_400_000

export interface SchedulePreset {
  id: "hour" | "evening" | "tomorrow" | "monday"
  label: string
  at: Date
}

function atLocal(base: Date, dayOffset: number, hour: number, minute = 0): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hour, minute, 0, 0)
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

/** `HH:MM`, 24-hour, as the time row shows and takes it. */
export function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** The quick choices: In 1 hour, This evening 18:00 (gone from 17:00 on), Tomorrow 09:00, Monday 09:00 (gone when Monday
 *  is tomorrow, which the row above already says). */
export function schedulePresets(now: Date): SchedulePreset[] {
  const presets: SchedulePreset[] = [
    { id: "hour", label: "In 1 hour", at: new Date(Math.floor(now.getTime() / 60_000) * 60_000 + 3_600_000) },
  ]
  if (now.getHours() < 17) presets.push({ id: "evening", label: "This evening 18:00", at: atLocal(now, 0, 18) })
  presets.push({ id: "tomorrow", label: "Tomorrow 09:00", at: atLocal(now, 1, 9) })
  const untilMonday = ((8 - now.getDay()) % 7) || 7 // days to the next Monday, never today
  if (untilMonday > 1) presets.push({ id: "monday", label: "Monday 09:00", at: atLocal(now, untilMonday, 9) })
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

const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short" })
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" })
const MONTH_DAY_YEAR = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" })

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** A scheduled time as a person says it: `Today 18:00`, `Tomorrow 09:00`, `Mon 09:00` within the week, `Dec 20, 09:00`
 *  beyond it, with the year once it is not this one. Local time zone. */
export function formatWhen(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS)
  const clock = formatClock(at)
  if (days === 0) return `Today ${clock}`
  if (days === 1) return `Tomorrow ${clock}`
  if (days > 1 && days < 7) return `${WEEKDAY.format(at)} ${clock}`
  const date = at.getFullYear() === now.getFullYear() ? MONTH_DAY.format(at) : MONTH_DAY_YEAR.format(at)
  return `${date}, ${clock}`
}

/** The chip's words for a scheduled dispatch: `Starts Mon 09:00`, `Starts today 18:00` (the day word reads as prose after "Starts"). */
export function formatStarts(iso: string, now: Date = new Date()): string {
  return `Starts ${formatWhen(iso, now).replace(/^(Today|Tomorrow)/, (word) => word.toLowerCase())}`
}

const FULL_WHEN = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

/** A scheduled time in full, for a tooltip or an accessible name: `Mon, Dec 16, 2026, 09:00`. */
export function formatFullWhen(iso: string): string {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? iso : FULL_WHEN.format(at)
}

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
