import type {
  BlockWire, BusyWire, CalendarWire, DayLoadWire, DeadlineWire, ExternalWire, OverrideWire, PreviewWire, ScheduleWire, StartWire,
} from "@/lib/calendar-api"
import { offName } from "./labels"
import { addDays, daysBetween, daysInMonth, DAY_MIN, instantAt, minuteOf, mondayOf, monthStart, weekdayKey, zoned } from "./time"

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
  /** The Todos a repeat starts an employee on this day: lines on the day, with no block and no deadline. */
  starts: StartWire[]
  /** The zone the reader reads the day in, which says the hour of a start. */
  zone: string
  override?: OverrideWire
  /** The working hours that fall on the day: the default schedule's. */
  work: Array<[number, number]>
  /** The parts of the day an override or time off closes. */
  closed: Array<[number, number]>
  /** Whether any schedule is known, so that hours outside `work` are outside the working day and not just unknown. */
  scheduled: boolean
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

/** The day a start falls on: a whole-day one is on the day its calendar names it, whatever zone it is read from; a timed one where the reader's zone puts it. */
export const startDay = (start: Pick<StartWire, "at" | "dateOnly">, zone: string, calendarZone: string): string =>
  zoned(start.at, start.dateOnly ? calendarZone : zone).day

/** A repeat's day can have a preview for each block of its work: they are told apart by when they start. */
const previewKey = (preview: PreviewWire): string => `preview-${preview.seriesId}-${preview.date}-${preview.start ?? ""}`

const previewSpan = (preview: PreviewWire, day: string, zone: string) =>
  (preview.start && preview.end ? clip(preview.start, preview.end, day, zone) : null)

/** What each kind of item is drawn from on the day, clipped to it. */
function itemsOn(data: CalendarData, day: string, zone: string): CalendarItem[] {
  const items: CalendarItem[] = []
  const add = (item: { kind: CalendarItem["kind"]; key: string } & Record<string, unknown>, span: { start: number; end: number } | null) => {
    if (span) items.push({ ...item, ...span } as CalendarItem)
  }
  for (const block of data.blocks) add({ kind: "block", key: block.id, block }, clip(block.start, block.end, day, zone))
  for (const busy of data.busy) add({ kind: "busy", key: `${busy.id}@${busy.start}`, busy }, busy.allDay ? null : clip(busy.start, busy.end, day, zone))
  for (const external of data.external) add({ kind: "external", key: external.id, external }, external.allDay ? null : clip(external.start, external.end, day, zone))
  for (const preview of data.previews ?? []) add({ kind: "preview", key: previewKey(preview), preview }, previewSpan(preview, day, zone))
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
    starts: (data.starts ?? []).filter((start) => startDay(start, zone, data.timeZone) === day).sort((a, b) => a.at.localeCompare(b.at) || a.todoId.localeCompare(b.todoId)),
    zone,
    override: overrideOn(data, day),
    work: workOn(data, day, zone, defaultScheduleId),
    closed: closedOn(data, day, zone),
    scheduled: data.schedules.length > 0,
    calendarZone: data.timeZone,
    load: data.days.find((load) => load.date === day),
  }
}

/** A calendar nothing is known of yet: its days, its hours and the time it is are drawn from this until it has been read. */
export const unreadCalendar = (timeZone: string): CalendarWire => ({
  owner: "", timeZone, from: "", to: "", schedules: [], overrides: [], busy: [], external: [], blocks: [], deadlines: [], unscheduled: [], atRisk: [], days: [],
  lastRun: null, sync: { connected: false, lastSyncAt: null, status: null, lastError: null }, changedSinceSeen: [], nextRunAt: null,
})

/** A day as the row of seven gives it. */
export const stripDay = (day: DayModel) =>
  ({ day: day.day, isToday: day.isToday, off: isDayOff(day), offName: offName(day.timeOff), closed: isDayOff(day) || (day.scheduled && day.work.length === 0), mark: dueMark(day) })

/** The seven days, from today in whole weeks, that hold `day`. */
export const weekOf = (day: string, today: string): string[] => daysFrom(addDays(today, Math.floor(daysBetween(today, day) / 7) * 7), 7)

/* ── Which days a view shows ────────────────────────────────────────────────── */

export type ViewMode = "day" | "week" | "month" | "agenda"

/** A view as it was kept: the 7-day view an earlier release had is the Week view, which starts on the same day. */
export function parseView(kept: unknown): ViewMode {
  if (kept === "day" || kept === "month" || kept === "agenda") return kept
  return "week"
}

export const daysFrom = (first: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => addDays(first, index))

/** The narrowest a day's column may be drawn before the Week view gives up a day, and the most days it holds. */
export const DAY_COLUMN_PX = 132
export const WEEK_MIN_DAYS = 7
export const WEEK_MAX_DAYS = 14
/** The hours' labels, to the left of the first column. */
export const HOUR_GUTTER_PX = 52
/** A phone's reaches the edge of the screen, which its words stay clear of. */
export const PHONE_GUTTER_PX = 60

/** How many days the Week view shows in a pane `width` wide: as many as fit at about 132px, from 7 to 14. A pane that has
 *  not been measured shows 7. */
export function weekDayCount(width: number | null): number {
  if (width === null || !Number.isFinite(width)) return WEEK_MIN_DAYS
  return Math.min(WEEK_MAX_DAYS, Math.max(WEEK_MIN_DAYS, Math.floor((width - HOUR_GUTTER_PX) / DAY_COLUMN_PX)))
}

/** The days of the Day and Week views: from `anchor`, one or `count` of them. Month has its own grid (`monthGrid`), and Agenda its own list. */
export const viewDays = (mode: ViewMode, anchor: string, count: number = WEEK_MIN_DAYS): string[] =>
  daysFrom(anchor, mode === "day" ? 1 : count)

/** The Month view's days: Monday first, the whole weeks that hold the month, so 28 to 42 days. */
export interface MonthGrid {
  /** The first of the month shown. */
  month: string
  days: string[]
}

export function monthGrid(anchor: string): MonthGrid {
  const month = monthStart(anchor)
  const first = mondayOf(month)
  const lead = Math.round((Date.parse(month) - Date.parse(first)) / 86_400_000)
  const weeks = Math.ceil((lead + daysInMonth(month)) / 7)
  return { month, days: daysFrom(first, weeks * 7) }
}

/** The most days a read may cover (`MAX_RANGE_DAYS` in the gateway's `calendar/range.ts`, which this must not exceed). */
export const MAX_READ_DAYS = 42

/** What the month's own read asks for: its weeks and nothing more, since `readBounds` covers 40 days from its first and a
 *  month's weeks may start a week before the one it was opened from. */
export const monthBounds = (grid: MonthGrid): { from: string; to: string } => ({ from: grid.days[0]!, to: grid.days[grid.days.length - 1]! })

/** Whether a deadline will be, or has been, missed: the one thing on the calendar that is red. */
export const isLate = (deadline: { state?: string | null }): boolean => deadline.state === "will_miss" || deadline.state === "missed"

/** What is due on a day in the order it is said: what will be missed first, then by time, and what has none last. */
export const dueOrder = (deadlines: readonly DeadlineWire[]): DeadlineWire[] =>
  [...deadlines].sort((a, b) => Number(isLate(b)) - Number(isLate(a)) || Number(a.dateOnly) - Number(b.dateOnly) || a.dueAt.localeCompare(b.dueAt))

/** What the date of a day says beside it: something is due, and whether it will be missed. */
export type DueMark = "late" | "due" | undefined
export const dueMark = ({ deadlines }: Pick<DayModel, "deadlines">): DueMark => (deadlines.some(isLate) ? "late" : deadlines.length > 0 ? "due" : undefined)

/** The hours of a day outside the working day, which the grid shades: all of a day off, and what the days' schedule leaves. A
 *  day with no schedule known has none. */
export function restHours(day: Pick<DayModel, "override" | "timeOff" | "work" | "scheduled">): Array<[number, number]> {
  if (isDayOff(day)) return [[0, DAY_MIN]]
  if (!day.scheduled) return []
  const rest: Array<[number, number]> = []
  let from = 0
  for (const [start, end] of union(day.work)) {
    if (start > from) rest.push([from, start])
    from = Math.max(from, end)
  }
  if (from < DAY_MIN) rest.push([from, DAY_MIN])
  return rest
}

/** A day nothing is planned on: time off, or one marked as having no tasks. */
export const isDayOff = (day: Pick<DayModel, "override" | "timeOff">): boolean => day.override?.kind === "off" || day.timeOff.length > 0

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

/** The grid runs the whole day, 00:00 to 24:00. */
export const FULL_DAY: GridWindow = { start: 0, end: DAY_MIN }

/** The hours the grid opens at, as the minute to put at the top of the hours area, or null to put `now` a third of the way
 *  down. With today shown it is the time now; otherwise half an hour before the first of the days' working hours and
 *  items, and 07:30 when there are none. */
export const OPENING_LEAD_MIN = 30
const FALLBACK_OPENING_MIN = 8 * 60

export function openingTop(days: DayModel[], nowMinute: number | null): { minute: number; third: boolean } {
  if (nowMinute !== null && days.some((day) => day.isToday)) return { minute: nowMinute, third: true }
  const firsts = days.flatMap((day) => [...day.work.map((range) => range[0]), ...day.items.map((item) => item.start)])
  const first = firsts.length > 0 ? Math.min(...firsts) : FALLBACK_OPENING_MIN
  return { minute: Math.max(0, first - OPENING_LEAD_MIN), third: false }
}

export type Laned<T> = T & { lane: number; lanes: number; tied: boolean }

/** Items that overlap share their column side by side. When some of them start the same minute, `tied` is set on all of the
 *  cluster: none of them is laid over another, and the width is shared equally. */
export function layoutLanes<T extends { start: number; end: number }>(items: readonly T[]): Laned<T>[] {
  const out: Laned<T>[] = []
  let cluster: Laned<T>[] = []
  let ends: number[] = []
  const flush = () => {
    const tied = new Set(cluster.map((item) => item.start)).size < cluster.length
    for (const item of cluster) {
      item.lanes = ends.length
      item.tied = tied
    }
    out.push(...cluster)
    cluster = []
    ends = []
  }
  for (const item of [...items].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (ends.length > 0 && item.start >= Math.max(...ends)) flush()
    let lane = ends.findIndex((end) => end <= item.start)
    if (lane === -1) lane = ends.length
    ends[lane] = item.end
    cluster.push({ ...item, lane, lanes: 1, tied: false })
  }
  flush()
  return out
}

/* ── Blocks ─────────────────────────────────────────────────────────────────── */

export const blockMinutes = (block: Pick<BlockWire, "start" | "end">): number =>
  Math.round((Date.parse(block.end) - Date.parse(block.start)) / 60_000)

export const isDone = (block: BlockWire): boolean => block.todoDone === true || block.doneMin >= blockMinutes(block)

/** An event made into a Todo is done when the Todo is, or has had the whole of its time counted. */
export const isEventDone = (event: ExternalWire): boolean =>
  Boolean(event.todoId) && (event.todoDone === true || (event.doneMin ?? 0) >= blockMinutes(event))

/** What Mark done writes: the block that holds the time, the Todo it is, and how much of it is counted, before and in all. */
export interface Markable { blockId: string; todoId: string; doneMin: number; length: number }

/** What Mark done would do to a block, or null where it is not offered: one that names no Todo, or is done. The block's sheet and the phone's swipe both ask this. */
export const blockToMark = (block: BlockWire): Markable | null =>
  (block.todoId && !isDone(block) ? { blockId: block.id, todoId: block.todoId, doneMin: block.doneMin, length: blockMinutes(block) } : null)

/** The same for an event that was made a Todo: its time is held by a block the event stands in for. With no title its Todo is not this person's to read. */
export function eventToMark(event: ExternalWire): Markable | null {
  const { title, todoId, blockId, doneMin = 0 } = event
  const length = blockMinutes(event)
  return title !== undefined && todoId && blockId && !isEventDone(event) ? { blockId, todoId, doneMin, length } : null
}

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
