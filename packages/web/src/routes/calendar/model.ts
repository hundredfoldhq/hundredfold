import type {
  BlockWire, BusyWire, CalendarWire, DayLoadWire, DeadlineWire, ExternalWire, OverrideWire, PreviewWire, ScheduleWire,
} from "@/lib/calendar-api"
import { addDays, DAY_MIN, instantAt, minuteOf, weekdayKey, zoned } from "./time"

/* `GET /api/calendar` as days a view can draw. Everything is read in the reader's zone, except what the gateway
 * stores as a whole day, which keeps its own day wherever it is read from. */

interface Timed {
  key: string
  /** Minutes of the day this item is drawn on, clipped to it. */
  start: number
  end: number
}

export type CalendarItem =
  | (Timed & { kind: "block"; block: BlockWire })
  | (Timed & { kind: "busy"; busy: BusyWire })
  | (Timed & { kind: "external"; external: ExternalWire })
  /** A repeat's next occurrence at a fixed time: not a Todo yet, so drawn dashed, and it holds its time. */
  | (Timed & { kind: "preview"; preview: PreviewWire })

export interface DayModel {
  day: string
  isToday: boolean
  /** The deadline strip: whole-day ones first, then by time. */
  deadlines: DeadlineWire[]
  /** Timed items, by start. */
  items: CalendarItem[]
  /** All-day busy time, which the strip names and the grid hatches. */
  timeOff: BusyWire[]
  /** All-day events from the external calendar, named beside it. */
  allDay: ExternalWire[]
  /** Repeats with no set time that have no Todo for this day yet: lines on the day, never under Due. */
  anyTime: PreviewWire[]
  override?: OverrideWire
  /** The working hours that fall on the day: the default schedule's. */
  work: Array<[number, number]>
  /** The parts of the day an override or time off closes. */
  closed: Array<[number, number]>
  /** The zone the calendar keeps its hours in, which may not be the reader's. */
  calendarZone: string
  load?: DayLoadWire
}

/** The part of `[start, end)` that falls on `day`, or null. */
function clip(start: string, end: string, day: string, zone: string): { start: number; end: number } | null {
  const from = zoned(start, zone)
  const to = zoned(end, zone)
  if (from.day > day || to.day < day) return null
  const clipped = { start: from.day < day ? 0 : from.minute, end: to.day > day ? DAY_MIN : to.minute }
  return clipped.end > clipped.start ? clipped : null
}

/** The days something all-day covers, in the zone of the calendar it was made on. */
function coversDay(busy: Pick<BusyWire, "start" | "end">, day: string, calendarZone: string): boolean {
  const first = zoned(busy.start, calendarZone).day
  const last = zoned(Date.parse(busy.end) - 1, calendarZone).day
  return first <= day && day <= last
}

/** What each kind of item is drawn from on the day, clipped to it. */
function itemsOn(data: CalendarData, day: string, zone: string): CalendarItem[] {
  const items: CalendarItem[] = []
  const add = (item: { kind: CalendarItem["kind"]; key: string } & Record<string, unknown>, span: { start: number; end: number } | null) => {
    if (span) items.push({ ...item, ...span } as CalendarItem)
  }
  for (const block of data.blocks) add({ kind: "block", key: block.id, block }, clip(block.start, block.end, day, zone))
  for (const busy of data.busy) add({ kind: "busy", key: `${busy.id}@${busy.start}`, busy }, busy.allDay ? null : clip(busy.start, busy.end, day, zone))
  for (const external of data.external) add({ kind: "external", key: external.id, external }, external.allDay ? null : clip(external.start, external.end, day, zone))
  for (const preview of data.previews ?? []) {
    add({ kind: "preview", key: `preview-${preview.seriesId}-${preview.date}`, preview }, preview.start && preview.end ? clip(preview.start, preview.end, day, zone) : null)
  }
  return items
}

type CalendarData = Pick<CalendarWire, "blocks" | "busy" | "external" | "previews">

function timedItems(data: CalendarWire, day: string, zone: string): CalendarItem[] {
  return itemsOn(data, day, zone).sort((a, b) => a.start - b.start || b.end - a.end || a.key.localeCompare(b.key))
}

/** A date-only deadline names a day, the UTC date of its instant; a timed one falls where the reader's zone puts it. */
export const deadlineDay = (deadline: Pick<DeadlineWire, "dueAt" | "dateOnly">, zone: string): string =>
  deadline.dateOnly ? deadline.dueAt.slice(0, 10) : zoned(deadline.dueAt, zone).day

/** What an override leaves closed: everything outside the ranges it keeps open. */
export function closedBy(override: OverrideWire | undefined): Array<[number, number]> {
  if (!override) return []
  const closed: Array<[number, number]> = []
  let from = 0
  for (const [open, close] of override.ranges) {
    const start = minuteOf(open) ?? 0
    if (start > from) closed.push([from, start])
    from = minuteOf(close) ?? DAY_MIN
  }
  if (from < DAY_MIN) closed.push([from, DAY_MIN])
  return closed
}

/** Ranges that overlap or touch, as one. */
function union(ranges: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else out.push([start, end])
  }
  return out
}

/** Hours of the day in `from`, the zone they are kept in, as the minutes of `day` the reader sees them on: what
 *  falls on it may belong to the date before or after. */
function onReaderDay(day: string, zone: string, from: string, ranges: (date: string) => Array<[number, number]>): Array<[number, number]> {
  return [-1, 0, 1].flatMap((offset) => {
    const date = addDays(day, offset)
    return ranges(date).flatMap(([start, end]): Array<[number, number]> => {
      const span = clip(instantAt(date, start, from), instantAt(date, end, from), day, zone)
      return span ? [[span.start, span.end]] : []
    })
  })
}

const overrideOn = (data: CalendarWire, date: string): OverrideWire | undefined =>
  data.overrides.find((other) => other.date === date)

const timeOffOn = (data: CalendarWire, date: string): BusyWire[] =>
  data.busy.filter((busy) => busy.allDay && coversDay(busy, date, data.timeZone))

/** A date closed as a whole: no tasks, or time off. */
const isShut = (data: CalendarWire, date: string): boolean =>
  overrideOn(data, date)?.kind === "off" || timeOffOn(data, date).length > 0

/** The default schedule's hours, which are the ones a day's load is counted in. Every other is somewhere a Todo may name
 *  to go, and not when the person works. With no default known, all of them. */
function workOn(data: CalendarWire, day: string, zone: string, defaultScheduleId: string | null | undefined): Array<[number, number]> {
  const own = data.schedules.filter((schedule) => schedule.id === defaultScheduleId)
  return union((own.length > 0 ? own : data.schedules).flatMap((schedule) =>
    onReaderDay(day, zone, schedule.timeZone ?? data.timeZone, (date) => (isShut(data, date) ? [] : workRanges(schedule, date)))))
}

/** A date shut as a whole closes that day wherever it is read from, and also the hours it covers where the calendar
 *  is, which may run into the day before or after. Other changes are times of day. */
function closedOn(data: CalendarWire, day: string, zone: string): Array<[number, number]> {
  if (isShut(data, day)) return [[0, DAY_MIN]]
  return union(onReaderDay(day, zone, data.timeZone, (date) =>
    (isShut(data, date) ? [[0, DAY_MIN]] : closedBy(overrideOn(data, date)))))
}

export function dayModel(data: CalendarWire, day: string, zone: string, today: string, defaultScheduleId?: string | null): DayModel {
  return {
    day,
    isToday: day === today,
    deadlines: data.deadlines
      .filter((deadline) => deadlineDay(deadline, zone) === day)
      .sort((a, b) => Number(b.dateOnly) - Number(a.dateOnly) || a.dueAt.localeCompare(b.dueAt)),
    items: timedItems(data, day, zone),
    timeOff: timeOffOn(data, day),
    allDay: data.external.filter((event) => event.allDay && coversDay(event, day, data.timeZone)),
    // A day by name: the day the repeat is for, wherever it is read from, as a whole-day deadline is.
    anyTime: (data.previews ?? []).filter((preview) => preview.start === null && preview.date === day),
    override: overrideOn(data, day),
    work: workOn(data, day, zone, defaultScheduleId),
    closed: closedOn(data, day, zone),
    calendarZone: data.timeZone,
    load: data.days.find((load) => load.date === day),
  }
}

/* ── Which days a view shows ────────────────────────────────────────────────── */

export type ViewMode = "day" | "week" | "7days"

export const daysFrom = (first: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => addDays(first, index))

export const viewDays = (mode: ViewMode, anchor: string): string[] => daysFrom(anchor, mode === "day" ? 1 : 7)

/** How many deadlines a day shows besides the ones in trouble, before it folds the rest. */
const CALM_SHOWN = 2

/** A day's deadlines as its strip shows them: every one in trouble, then a few of the others, hard ones first. */
export function foldDeadlines(deadlines: DeadlineWire[]): { shown: DeadlineWire[]; folded: DeadlineWire[] } {
  const calm = (deadline: DeadlineWire) => !deadline.state || deadline.state === "on_track"
  const troubled = deadlines.filter((deadline) => !calm(deadline))
  const others = deadlines.filter(calm).sort((a, b) => Number(b.kind === "hard") - Number(a.kind === "hard"))
  return { shown: [...troubled, ...others.slice(0, CALM_SHOWN)], folded: others.slice(CALM_SHOWN) }
}

/** Whether something covers the whole day, time off or an event, for the strip to name. */
export const hasAllDay = (day: Pick<DayModel, "timeOff" | "allDay">): boolean => day.timeOff.length > 0 || day.allDay.length > 0

/** A day nothing is planned on: time off, or one marked as having no tasks. */
export const isDayOff = (day: Pick<DayModel, "override" | "timeOff">): boolean => day.override?.kind === "off" || day.timeOff.length > 0

/** The week view leaves out a day with no working hours and nothing on it; the 7-day view keeps all seven. */
export function weekColumns(days: DayModel[]): DayModel[] {
  const kept = days.filter((day) =>
    day.isToday || day.items.length > 0 || day.deadlines.length > 0 || day.anyTime.length > 0 || hasAllDay(day) || Boolean(day.override)
    || day.work.length > 0)
  return kept.length > 0 ? kept : days
}

/**
 * The range a read asks for. It is much wider than any view: a block says which chunk of its Todo it is, and every
 * view has to count the same ones, and the next deadline is named from beyond the week. A week back and past the
 * scheduler's horizon, inside the gateway's 42 days. It also covers a reader whose zone is not the calendar's.
 */
export const readBounds = (first: string): { from: string; to: string } => ({ from: addDays(first, -7), to: addDays(first, 32) })

/* ── The grid's hours ───────────────────────────────────────────────────────── */

/** A schedule's hours on one date of its own zone. */
const workRanges = (schedule: ScheduleWire, date: string): Array<[number, number]> =>
  (schedule.weekly[weekdayKey(date)] ?? []).map(([from, to]) => [minuteOf(from) ?? 0, minuteOf(to) ?? DAY_MIN])

export interface GridWindow { start: number; end: number }

const DEFAULT_WINDOW: GridWindow = { start: 8 * 60, end: 19 * 60 }

/** Whole hours around the working hours of the days shown, widened to any item that runs into them. Items wholly
 *  before or after are listed above and below the grid instead of stretching it. */
export function gridWindow(days: DayModel[]): GridWindow {
  const work = days.flatMap((day) => day.work)
  let start = Math.min(DEFAULT_WINDOW.start, ...work.map((range) => range[0]))
  let end = Math.max(DEFAULT_WINDOW.end, ...work.map((range) => range[1]))
  for (const item of days.flatMap((day) => day.items)) {
    if (item.start < start && item.end > start) start = item.start
    if (item.end > end && item.start < end) end = item.end
  }
  return { start: Math.floor(start / 60) * 60, end: Math.min(DAY_MIN, Math.ceil(end / 60) * 60) }
}

export function splitByWindow(items: CalendarItem[], window: GridWindow) {
  return {
    early: items.filter((item) => item.end <= window.start),
    inside: items.filter((item) => item.end > window.start && item.start < window.end),
    late: items.filter((item) => item.start >= window.end),
  }
}

export type Laned<T> = T & { lane: number; lanes: number }

/** Items that overlap share their column side by side. */
export function layoutLanes<T extends { start: number; end: number }>(items: readonly T[]): Laned<T>[] {
  const out: Laned<T>[] = []
  let cluster: Laned<T>[] = []
  let ends: number[] = []
  const flush = () => {
    for (const item of cluster) item.lanes = ends.length
    out.push(...cluster)
    cluster = []
    ends = []
  }
  for (const item of [...items].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (ends.length > 0 && item.start >= Math.max(...ends)) flush()
    let lane = ends.findIndex((end) => end <= item.start)
    if (lane === -1) lane = ends.length
    ends[lane] = item.end
    cluster.push({ ...item, lane, lanes: 1 })
  }
  flush()
  return out
}

/* ── Blocks ─────────────────────────────────────────────────────────────────── */

export const blockMinutes = (block: Pick<BlockWire, "start" | "end">): number =>
  Math.round((Date.parse(block.end) - Date.parse(block.start)) / 60_000)

export const isDone = (block: BlockWire): boolean => block.doneMin >= blockMinutes(block)

/** "2 of 3" among the Todo's blocks in what was read; null for the only one. */
export function chunkOf(blocks: BlockWire[], block: BlockWire): { index: number; of: number } | null {
  if (!block.todoId) return null
  const own = blocks.filter((other) => other.todoId === block.todoId).sort((a, b) => a.start.localeCompare(b.start))
  return own.length > 1 ? { index: own.findIndex((other) => other.id === block.id) + 1, of: own.length } : null
}

/** A block the person may drag: it names its Todo, is not the Todo's fixed time, and is not done. */
export const isMovable = (block: BlockWire): boolean => Boolean(block.todoId) && block.source !== "fixed" && !isDone(block)

/** The instants a block moved to `minute` of `day` would take, keeping its length. */
export function movedSpan(day: string, minute: number, length: number, zone: string): { start: string; end: string } {
  const start = instantAt(day, minute, zone)
  return { start, end: new Date(Date.parse(start) + length * 60_000).toISOString() }
}
