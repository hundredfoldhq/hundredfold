import type { CalendarWire, SeriesWire } from "@/lib/calendar-api"
import { boardLook, NO_BOARD, type BoardLook } from "../board"
import { skippedBecause } from "@/lib/orders"
import { NO_TASKS, offName } from "../labels"
import { cardText, type Tone } from "../grid/card-text"
import { dayModel, dueMark, dueOrder, isDayOff, isLate, type CalendarItem, type DayModel, type DueMark, type MonthGrid } from "../model"
import { slugTitle } from "@/lib/department-name"
import { droppedOn, startWhen } from "../grid/day-extras"
import { seriesTitle } from "../series/series-text"
import { clock } from "../time"

/* The Month view's cells (plan call C73): what a day shows of itself in a few lines, and "N more" for the rest. */

/** Lines a cell holds before it has been measured, and the fewest it ever does. What does not fit is counted beside the date. */
export const MONTH_LINES = 4
/** Deadlines a cell gives lines to before its work and events have theirs. */
const DUE_LINES = 2

export type MonthLineKind = "deadline" | "work" | "event"

export interface MonthLine {
  key: string
  kind: MonthLineKind
  title: string
  /** Said before the title: its order is not kept. */
  flag?: string
  /** Only an event has a time, because work can move. */
  time?: string
  tone: Tone | "due" | "late"
  board: BoardLook
  /** What a reader who cannot see the line is told. */
  label: string
}

export interface MonthCell {
  day: string
  inMonth: boolean
  isToday: boolean
  lines: MonthLine[]
  /** What is drawn, and how many more there are. */
  shown: MonthLine[]
  more: number
  /** What its day off is called, when it is one. */
  off?: string
  /** Something is due on this day, and whether it will be missed. */
  mark: DueMark
  /** Everything on the day, for the date's accessible name. */
  count: number
}

/** The repeats that come every day, and so are on every cell: the grid names them, and a month would only be a column of them. */
export function everyDay(series: readonly SeriesWire[]): { seriesIds: ReadonlySet<string>; todoIds: ReadonlySet<string> } {
  const daily = series.filter(({ rule }) => rule.interval === 1 && (rule.freq === "daily" || (rule.freq === "weekly" && (rule.days?.length ?? 0) === 7)))
  return {
    seriesIds: new Set(daily.map((one) => one.id)),
    todoIds: new Set(daily.flatMap((one) => one.occurrences.map((occurrence) => occurrence.todoId))),
  }
}

/** Deadlines first, the ones that will be missed before the others. */
const deadlineLines = (day: DayModel, data: CalendarWire): MonthLine[] =>
  dueOrder(day.deadlines).map((deadline) => {
    const late = isLate(deadline)
    const board = boardLook(data, deadline.board, deadline.project)
    return {
      key: `deadline-${deadline.todoId}`, kind: "deadline", title: deadline.title, tone: late ? "late" : "due", board,
      label: [`Deadline: ${deadline.title}`, board.said, late && "will be missed"].filter(Boolean).join(", "),
    }
  })

const offOf = (day: DayModel): string | undefined => (isDayOff(day) ? offName(day.timeOff) ?? NO_TASKS : undefined)

type Ordered = MonthLine & { at: number }
type EveryDay = ReturnType<typeof everyDay>

const lineOf = (item: CalendarItem, data: CalendarWire, kind: MonthLineKind, time?: string): Ordered => {
  const { title, flag, tone, board } = cardText(item, data)
  return { key: item.key, kind, title, tone, board, ...(flag ? { flag } : {}), ...(time ? { time } : {}), label: [title, flag, board.said, time].filter(Boolean).join(", "), at: item.start }
}

/** A Todo in several blocks is one line a day, and what happens every day is left out, unless its order is not kept that day. */
function workItems(day: DayModel, data: CalendarWire, left: EveryDay): Ordered[] {
  const broken = new Set(day.items.flatMap((item) => (item.kind === "block" && item.block.outOfOrder ? [item.block.todoId] : [])))
  const seen = new Set<string>()
  return day.items.flatMap((item): Ordered[] => {
    if (item.kind !== "block") return []
    const owner = item.block.todoId ?? item.block.id
    if (seen.has(owner) || (left.todoIds.has(owner) && !broken.has(owner))) return []
    // Of a Todo in several blocks, the line is the one that says so.
    if (broken.has(owner) && !item.block.outOfOrder) return []
    seen.add(owner)
    return [lineOf(item, data, "work")]
  })
}

/** A working week: an event on this many days of one is an everyday thing. */
const EVERYDAY_DAYS = 5

const eventKey = (item: CalendarItem): string | undefined => {
  if (item.kind === "external") return `${item.external.title ?? ""}@${item.start}`
  return item.kind === "busy" && item.busy.kind === "event" ? `${item.busy.title ?? ""}@${item.start}` : undefined
}

/** `eventKey`, and repeating Unavailable time too (a lunch hour): the Agenda folds it as it does an event, while Month, which draws no
 *  blocked time, goes on counting events alone. */
export const repeatingKey = (item: CalendarItem): string | undefined =>
  eventKey(item) ?? (item.kind === "busy" && item.busy.kind === "unavailable" && item.busy.repeat ? `${item.busy.title ?? ""}@${item.start}` : undefined)

/** The events that come every working day at one time, a stand-up say: what is sent of one does not say that it repeats. */
export function everydayEvents(days: readonly DayModel[], keyOf: (item: CalendarItem) => string | undefined = eventKey): ReadonlySet<string> {
  const everyday = new Set<string>()
  for (let week = 0; week < days.length; week += 7) {
    const seen = new Map<string, number>()
    for (const day of days.slice(week, week + 7)) {
      for (const key of new Set(day.items.flatMap((item) => keyOf(item) ?? []))) seen.set(key, (seen.get(key) ?? 0) + 1)
    }
    for (const [key, count] of seen) if (count >= EVERYDAY_DAYS) everyday.add(key)
  }
  return everyday
}

/** Events, which have a time: a Google event, or a Fixed event. Blocked time is not work or an event, and is left out. */
function eventItems(day: DayModel, data: CalendarWire, everyday: ReadonlySet<string>): Ordered[] {
  return day.items
    .filter((item) => { const key = eventKey(item); return key !== undefined && !everyday.has(key) })
    .map((item) => lineOf(item, data, "event", clock(item.start)))
}

/** A repeat to come at a fixed time is a line of its day, unless it comes every day. */
function previewItems(day: DayModel, data: CalendarWire, left: EveryDay): Ordered[] {
  return day.items.flatMap((item) => (item.kind === "preview" && !left.seriesIds.has(item.preview.seriesId) ? [lineOf(item, data, "work")] : []))
}

/** The days' Todos that were dropped with the one they must come after, and hold no time: each said on its day. */
function droppedItems(day: DayModel, data: CalendarWire, series: readonly SeriesWire[]): Ordered[] {
  return droppedOn(day.day, data, series).map(({ series: one, todoId, skippedFor }) => {
    const title = seriesTitle(one)
    const board = boardLook(data, one.board, one.project)
    return { key: `dropped-${todoId}`, kind: "work", title, tone: "skipped", board, label: [title, skippedBecause(skippedFor), board.said].filter(Boolean).join(", "), at: -1 }
  })
}

/** What has no time to be put at, and comes before what has one: a repeat with no hour, and an event that lasts all day. */
function untimedItems(day: DayModel, data: CalendarWire, left: EveryDay, nameOf: (employee: string) => string): Ordered[] {
  const repeats = day.anyTime.filter((preview) => !left.seriesIds.has(preview.seriesId)).map((preview): Ordered => {
    const title = preview.title || "Repeating Todo"
    const when = preview.startsAt === undefined ? "any time" : `starts ${startWhen(preview.startsAt, day.zone)}`
    return { key: `any-${preview.seriesId}-${preview.date}`, kind: "work", title, tone: "preview", board: boardLook(data, preview.board, preview.project), label: `${title}, repeating, ${when}`, at: -1 }
  })
  // The Todos a repeat starts its employee on: a line, with no hour of the person's, and the time it starts said by its name.
  const starts = day.starts.filter((start) => !left.todoIds.has(start.todoId)).map((start): Ordered => {
    const title = start.title || "Repeating Todo"
    const board = boardLook(data, start.board, start.project)
    const said = `starts ${start.employee ? nameOf(start.employee) : "its agent"} ${startWhen(start.dateOnly ? null : start.at, day.zone)}`
    return { key: `start-${start.todoId}`, kind: "work", title, tone: "work", board, label: [title, board.said, "repeating", said].filter(Boolean).join(", "), at: -1 }
  })
  const events = day.allDay.map((event): Ordered => {
    const title = event.title ?? "Busy"
    return { key: event.id, kind: "event", title, tone: "event", board: NO_BOARD, label: `${title}, all day`, at: -1 }
  })
  return [...repeats, ...starts, ...events]
}

/** Work and events in order. */
function workLines(day: DayModel, data: CalendarWire, { series, left, everyday, nameOf }: LineReading): MonthLine[] {
  return [...droppedItems(day, data, series), ...untimedItems(day, data, left, nameOf), ...workItems(day, data, left), ...eventItems(day, data, everyday), ...previewItems(day, data, left)]
    .sort((a, b) => a.at - b.at)
    .map(({ at: _at, ...line }) => line)
}

interface LineReading { series: readonly SeriesWire[]; left: EveryDay; everyday: ReadonlySet<string>; nameOf: (employee: string) => string }

export interface MonthReading {
  zone: string
  today: string
  series: readonly SeriesWire[]
  defaultScheduleId?: string | null
  /** An employee's name as the app knows it, for what a start says; by default its slug made readable. */
  nameOf?: (employee: string) => string
}

/** What a cell draws of its lines: a few deadlines, then work and events, then whatever deadlines there is still room for.
 *  Work whose order is not kept is not the work that is left out, as what says so is its line. */
function fitted(due: MonthLine[], work: MonthLine[], room: number): MonthLine[] {
  const first = due.slice(0, Math.max(DUE_LINES, room - work.length))
  const left = Math.max(0, room - first.length)
  const flagged = new Set(work.filter((line) => line.flag).slice(0, left))
  const rest = new Set(work.filter((line) => !line.flag).slice(0, left - flagged.size))
  return [...first, ...work.filter((line) => flagged.has(line) || rest.has(line))].slice(0, room)
}

export function monthCells(data: CalendarWire, grid: MonthGrid, { zone, today, series, defaultScheduleId, nameOf = slugTitle }: MonthReading, room = MONTH_LINES): MonthCell[] {
  const left = everyDay(series)
  const models = grid.days.map((day) => dayModel(data, day, zone, today, defaultScheduleId))
  const everyday = everydayEvents(models)
  return models.map((model) => {
    const { day } = model
    const due = deadlineLines(model, data)
    const work = workLines(model, data, { series, left, everyday, nameOf })
    const lines = [...due, ...work]
    const shown = fitted(due, work, room)
    return {
      day, inMonth: day.slice(0, 7) === grid.month.slice(0, 7), isToday: model.isToday, lines, shown, more: lines.length - shown.length,
      off: offOf(model), mark: dueMark(model), count: lines.length,
    }
  })
}
