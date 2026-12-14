/**
 * The zone and day-boundary arithmetic the placer needs, on `Intl` alone.
 * Instants are epoch minutes; wall clock is read and written per IANA zone.
 */

import type { Instant, LocalDate, Weekday } from "./types.js"

const WEEKDAYS: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
const MINUTE_MS = 60_000
const DAY_MIN = 24 * 60
/** Every zone transition since 1970 falls on a quarter hour, so an offset holds across one. */
const OFFSET_STEP = 15

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
    formatters.set(zone, formatter)
  }
  return formatter
}

export function toMin(instant: Instant): number {
  return Math.floor(Date.parse(instant) / MINUTE_MS)
}

export function toInstant(min: number): Instant {
  return new Date(min * MINUTE_MS).toISOString()
}

// A placement turns the same few hundred dates into numbers and back tens of thousands of times.
const dayNumbers = new Map<LocalDate, number>()
const dates = new Map<number, LocalDate>()

/** Whole days since 1970-01-01 for a calendar date, ignoring zones. */
export function dayNumber(date: LocalDate): number {
  let found = dayNumbers.get(date)
  if (found === undefined) {
    const [year, month, day] = date.split("-").map(Number)
    found = Math.floor(Date.UTC(year, month - 1, day) / (DAY_MIN * MINUTE_MS))
    dayNumbers.set(date, found)
  }
  return found
}

export function dateOfDay(day: number): LocalDate {
  let date = dates.get(day)
  if (date === undefined) {
    date = new Date(day * DAY_MIN * MINUTE_MS).toISOString().slice(0, 10)
    dates.set(day, date)
  }
  return date
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return dateOfDay(dayNumber(date) + days)
}

export function weekdayOf(date: LocalDate): Weekday {
  // 1970-01-01 was a Thursday.
  return WEEKDAYS[(((dayNumber(date) + 4) % 7) + 7) % 7]
}

/** `"17:30"` as minutes after midnight. */
export function clockMin(clock: string): number {
  const [hours, minutes] = clock.split(":").map(Number)
  return hours * 60 + minutes
}

export interface LocalTime {
  date: LocalDate
  /** Minutes after local midnight. */
  minute: number
}

/** Reading an offset through `Intl` is the slow part, and an offset never changes, so every call shares them. */
const offsetsByZone = new Map<string, Map<number, number>>()

function offsetsFor(zone: string): Map<number, number> {
  let offsets = offsetsByZone.get(zone)
  if (!offsets) {
    offsets = new Map()
    offsetsByZone.set(zone, offsets)
  }
  return offsets
}

export class Zone {
  private readonly offsets: Map<number, number>
  private readonly midnights = new Map<LocalDate, number>()

  constructor(readonly name: string) {
    this.offsets = offsetsFor(name)
  }

  /** Minutes to add to an instant to get this zone's wall clock. */
  private offset(min: number): number {
    const step = Math.floor(min / OFFSET_STEP)
    let offset = this.offsets.get(step)
    if (offset === undefined) {
      offset = this.readOffset(step * OFFSET_STEP)
      this.offsets.set(step, offset)
    }
    return offset
  }

  private readOffset(min: number): number {
    const parts: Record<string, number> = {}
    for (const part of formatterFor(this.name).formatToParts(min * MINUTE_MS)) {
      if (part.type !== "literal") parts[part.type] = Number(part.value)
    }
    const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
    return wall / MINUTE_MS - min
  }

  local(min: number): LocalTime {
    const wall = min + this.offset(min)
    const day = Math.floor(wall / DAY_MIN)
    return { date: dateOfDay(day), minute: wall - day * DAY_MIN }
  }

  dateOf(min: number): LocalDate {
    return this.local(min).date
  }

  /**
   * The instant a wall-clock time names. A time skipped by a spring-forward
   * change becomes the first valid instant after it; a time repeated by the
   * autumn change is its first occurrence.
   */
  at(date: LocalDate, minute: number): number {
    const wall = dayNumber(date) * DAY_MIN + minute
    const before = wall - this.offset(wall - DAY_MIN)
    const after = wall - this.offset(wall + DAY_MIN)
    const valid = [before, after].filter((min) => min + this.offset(min) === wall)
    if (valid.length > 0) return Math.min(...valid)
    return this.transition(Math.min(before, after), Math.max(before, after))
  }

  /** The first instant in (low, high] on the far side of the offset change between them. */
  private transition(low: number, high: number): number {
    const start = this.offset(low)
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2)
      if (this.offset(middle) === start) low = middle
      else high = middle
    }
    return high
  }

  startOfDay(date: LocalDate): number {
    let start = this.midnights.get(date)
    if (start === undefined) {
      start = this.at(date, 0)
      this.midnights.set(date, start)
    }
    return start
  }
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** `"Fri 8 Jan"`. */
export function formatDay(date: LocalDate): string {
  const [, month, day] = date.split("-").map(Number)
  return `${DAY_NAMES[WEEKDAYS.indexOf(weekdayOf(date))]} ${day} ${MONTH_NAMES[month - 1]}`
}

export function formatClock(minute: number): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`
}

export function formatDuration(min: number): string {
  const hours = Math.floor(min / 60)
  const rest = min % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}
