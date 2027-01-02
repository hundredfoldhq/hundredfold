/**
 * A Todo's dates in the web app (specs/013-todo-calendar FR-010, FR-011).
 *
 * A date-only value names a whole day: the UTC date of its stored instant, so it reads the same in every zone.
 * A timed one is read in the user's time zone. What the gateway is sent is a bare `YYYY-MM-DD`, or a date-time
 * without an offset, which it reads in that same zone.
 */

export interface TodoDateValue {
  /** `YYYY-MM-DD`. */
  day: string
  /** `HH:MM`, or null for the whole day. */
  time: string | null
}

export type TodoDateField = "dueAt" | "startAt"

export interface DatedTodo {
  dueAt?: string | null
  startAt?: string | null
  dueDateOnly?: boolean
  startDateOnly?: boolean
}

const FLAG = { dueAt: "dueDateOnly", startAt: "startDateOnly" } as const

export const browserTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(zone: string): Intl.DateTimeFormat {
  let found = formatters.get(zone)
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    })
    formatters.set(zone, found)
  }
  return found
}

/** The date and clock time `zone` reads at an instant. */
export function wallClockIn(instant: number, zone: string): { day: string; time: string } {
  const parts: Record<string, string> = {}
  for (const { type, value } of formatterFor(zone).formatToParts(instant)) parts[type] = value
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` }
}

/** A stored instant as the day, and the time if it has one, that the user sees. Undefined for no date at all. */
export function todoDateValue(at: string, dateOnly: boolean, zone: string): TodoDateValue | undefined {
  const instant = Date.parse(at)
  if (Number.isNaN(instant)) return undefined
  if (dateOnly) return { day: new Date(instant).toISOString().slice(0, 10), time: null }
  return wallClockIn(instant, zone)
}

/** One of a Todo's dates as the user sees it, or null when the Todo has none. */
export function todoDateOf(item: DatedTodo, field: TodoDateField, zone: string): TodoDateValue | null {
  const at = item[field]
  return at ? todoDateValue(at, item[FLAG[field]] === true, zone) ?? null : null
}

/** What the gateway is sent: a bare date, or a date-time without an offset. */
export const wireDate = ({ day, time }: TodoDateValue): string => (time ? `${day}T${time}` : day)

/**
 * The instant the gateway will store for a value, for showing it before the gateway answers. A time a clock change
 * skips moves forward by the gap, and one it repeats takes the first, as the gateway reads them.
 */
export function instantOf({ day, time }: TodoDateValue, zone: string): string {
  if (!time) return `${day}T00:00:00.000Z`
  const naive = Date.parse(`${day}T${time}:00.000Z`)
  const offsetAt = (instant: number) => {
    const wall = wallClockIn(instant, zone)
    return Date.parse(`${wall.day}T${wall.time}:00.000Z`) - Math.floor(instant / 60_000) * 60_000
  }
  const candidates = [offsetAt(naive - 86_400_000), offsetAt(naive + 86_400_000)].map((offset) => naive - offset)
  const matching = candidates.filter((instant) => naive - offsetAt(instant) === instant)
  return new Date(matching.length > 0 ? Math.min(...matching) : candidates[0]!).toISOString()
}

/** The fields a chosen date leaves on a Todo, ahead of the gateway's answer. */
export function shownDate(field: TodoDateField, value: TodoDateValue | null, zone: string): DatedTodo {
  return { [field]: value ? instantOf(value, zone) : null, [FLAG[field]]: value !== null && value.time === null }
}

/** `Dec 16`, or `Dec 16, 09:00` for a timed value; `Dec 16, 2028` once the year is not this one in the user's zone. */
export function formatDateValue({ day, time }: TodoDateValue, zone: string, now = Date.now()): string {
  const year = day.slice(0, 4) === wallClockIn(now, zone).day.slice(0, 4) ? undefined : "numeric"
  const date = new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year, timeZone: "UTC" })
  return time ? `${date}, ${time}` : date
}

export function formatTodoDate(at: string, dateOnly: boolean, zone: string, now = Date.now()): string {
  const value = todoDateValue(at, dateOnly, zone)
  return value ? formatDateValue(value, zone, now) : ""
}

/** A whole day is overdue once it is over in the user's zone; a time, once it has passed. */
export function isOverdue(at: string, dateOnly: boolean, zone: string, now: number): boolean {
  if (!dateOnly) return Date.parse(at) < now
  const value = todoDateValue(at, true, zone)
  return value !== undefined && value.day < wallClockIn(now, zone).day
}

/** Whether a start date is still to come: a whole day, until it begins in the user's zone; a time, until it passes. */
export function startsLater(at: string, dateOnly: boolean, zone: string, now: number): boolean {
  if (!dateOnly) return Date.parse(at) > now
  const value = todoDateValue(at, true, zone)
  return value !== undefined && value.day > wallClockIn(now, zone).day
}

/** The last instant a Todo's deadline allows: a time's own, or the end of a whole day in the user's zone. */
export function deadlineLimit(item: DatedTodo, zone: string): string | null {
  if (!item.dueAt || !item.dueDateOnly) return item.dueAt ?? null
  const next = new Date(Date.parse(item.dueAt.slice(0, 10)) + 86_400_000).toISOString().slice(0, 10)
  return new Date(Date.parse(instantOf({ day: next, time: "00:00" }, zone)) - 60_000).toISOString()
}
