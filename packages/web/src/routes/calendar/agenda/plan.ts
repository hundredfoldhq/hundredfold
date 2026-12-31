import type { CalendarWire, DeadlineWire, OccurrenceWire, SeriesWire } from "@/lib/calendar-api"
import { cardText } from "../grid/card-text"
import { anyTimeOf, type AnyTimeEntry } from "../grid/day-extras"
import { NO_TASKS, offName } from "../labels"
import { dayModel, dueOrder, isDayOff, isDone, type CalendarItem, type DayModel } from "../model"
import { everyDay, everydayEvents, repeatingKey } from "../month/month-model"
import { addDays, clock, mondayOf, zoned } from "../time"

/* The Agenda as data: what the list is made of, before anything is drawn. It is one list from today on, grouped by day, with what
 * is overdue first. Nothing here reads the screen or the clock but through its input, so every rule of the list is tested on its own. */

const DAY_MS = 24 * 60 * 60_000

export interface AgendaInput {
  /** The pages read so far, joined (`join-pages.ts`). */
  data: CalendarWire
  series: readonly SeriesWire[]
  today: string
  zone: string
  /** The instant it is. */
  now: number
  /** The last day the pages cover, which the list runs to. */
  last: string
  nameOf: (employee: string) => string
  /** The days as `dayModels` made them, when the caller keeps them between plans: they do not change with the time of day, and the rest of the plan does. */
  models?: readonly DayModel[]
}

/** One Todo that is overdue, or one must-do repeat that has overdue occurrences, which is the one row for all of its Todos. */
export type OverdueRow =
  | { kind: "todo"; key: string; deadline: DeadlineWire; at: number }
  | { kind: "repeat"; key: string; series: SeriesWire; head: OccurrenceWire; count: number; at: number }

/** What the day holds, listed as it is drawn: all-day events, what is due, what has no hour, then what has one. */
export interface AgendaDay {
  kind: "day"
  key: string
  day: string
  model: DayModel
  events: AnyTimeEntry[]
  due: DeadlineWire[]
  any: AnyTimeEntry[]
  /** Today only: what has ended, in one line that opens. */
  earlier?: { items: CalendarItem[]; said: string }
  /** What is listed by its time: today, from what is going on now. */
  items: CalendarItem[]
  /** After today only: what happens every day, in one line that opens. */
  everyday?: { items: CalendarItem[]; any: AnyTimeEntry[]; said: string }
  /** The blocks that are inside one of those two lines, each with the line's id, so a block asked for by its id can open the line it is in. */
  folded: ReadonlyMap<string, string>
}

/** A day with nothing on it, three or more in a row as one line with the range, or a day off, which has its own line and its name. */
export interface AgendaQuiet {
  kind: "quiet"
  key: string
  first: string
  last: string
  /** What a day off is called. */
  off?: string
}

export type AgendaEntry =
  | { kind: "overdue"; key: "overdue"; rows: OverdueRow[] }
  | AgendaDay
  | AgendaQuiet
  /** After the last day work is planned for, which it names. */
  | { kind: "plan-end"; key: "plan-end"; day: string }

export interface AgendaPlan {
  entries: AgendaEntry[]
}

/* ── Which of the read falls on a day ───────────────────────────────────────── */

/**
 * What a day is drawn from: the reads' lists, cut to what lies near it. A day model looks through every item it is given, and the
 * list holds half a year of days, so each is given a few days of the read and not the whole of it. What it does not need (the hours
 * of the schedule, which only the grid shades) it is not given.
 */
function slicer(data: CalendarWire): (day: string) => CalendarWire {
  const span = <T extends { start: string; end: string }>(rows: readonly T[]) => rows.map((row) => ({ row, from: Date.parse(row.start), to: Date.parse(row.end) }))
  const blocks = span(data.blocks)
  const busy = span(data.busy)
  const external = span(data.external)
  const deadlines = data.deadlines.map((row) => ({ row, at: Date.parse(row.dueAt) }))
  const starts = (data.starts ?? []).map((row) => ({ row, at: Date.parse(row.at) }))
  const previews = data.previews ?? []
  return (day) => {
    const from = Date.parse(`${day}T00:00:00Z`) - 2 * DAY_MS
    const to = from + 5 * DAY_MS
    const near = ({ from: start, to: end }: { from: number; to: number }) => start < to && end > from
    const lo = addDays(day, -2)
    const hi = addDays(day, 2)
    const before = addDays(day, -1)
    const after = addDays(day, 1)
    return {
      ...data,
      schedules: [],
      blocks: blocks.filter(near).map(({ row }) => row),
      busy: busy.filter(near).map(({ row }) => row),
      external: external.filter(near).map(({ row }) => row),
      deadlines: deadlines.filter(({ at }) => at >= from && at < to).map(({ row }) => row),
      starts: starts.filter(({ at }) => at >= from && at < to).map(({ row }) => row),
      previews: previews.filter((preview) => preview.date >= lo && preview.date <= hi),
      overrides: data.overrides.filter((override) => override.date >= before && override.date <= after),
      days: [],
    }
  }
}

/* ── What is overdue ────────────────────────────────────────────────────────── */

/** The occurrences of a must-do repeat that are open and past their deadline, oldest first. */
const lateOccurrences = (one: SeriesWire, now: number): OccurrenceWire[] =>
  one.occurrences.filter((occurrence) => occurrence.closedAt === null && Date.parse(occurrence.dueAt) <= now)

/** The must-do repeats that have overdue occurrences, each with them. */
const owing = (series: readonly SeriesWire[], now: number) =>
  series.filter((one) => one.kind === "must_do" && one.overdueCount > 0).map((one) => ({ one, late: lateOccurrences(one, now) })).filter(({ late }) => late.length > 0)

/**
 * Every overdue Todo, oldest first, and one row for each must-do repeat with some, in the place of the Todos it has made: they
 * are not listed again beside it. `listed` is every Todo the rows stand for, which is not listed under Due as well.
 */
export function overdueRows(data: Pick<CalendarWire, "overdue">, series: readonly SeriesWire[], now: number): { rows: OverdueRow[]; listed: ReadonlySet<string> } {
  const repeats = owing(series, now)
  const covered = new Set(repeats.flatMap(({ late }) => late.map((occurrence) => occurrence.todoId)))
  const todos = (data.overdue ?? []).filter((deadline) => !covered.has(deadline.todoId))
    .map((deadline): OverdueRow => ({ kind: "todo", key: `overdue-${deadline.todoId}`, deadline, at: Date.parse(deadline.dueAt) }))
  const rows = repeats.map(({ one, late }): OverdueRow =>
    ({ kind: "repeat", key: `repeat-${one.id}`, series: one, head: late[0]!, count: one.overdueCount, at: Date.parse(late[0]!.dueAt) }))
  return { rows: [...todos, ...rows].sort((a, b) => a.at - b.at), listed: new Set([...covered, ...todos.map((row) => (row.kind === "todo" ? row.deadline.todoId : ""))]) }
}

/* ── One day ────────────────────────────────────────────────────────────────── */

const plural = (count: number, one: string, many: string = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/** What an item that has ended is counted as. */
function endedAs(item: CalendarItem, skipped: ReadonlySet<string>): "done" | "skipped" | "event" | "other" {
  if (item.kind === "external" || (item.kind === "busy" && item.busy.kind === "event")) return "event"
  if (item.kind !== "block") return "other"
  if (item.block.todoId !== undefined && skipped.has(item.block.todoId)) return "skipped"
  return isDone(item.block) ? "done" : "other"
}

/** What has ended today, counted: "2 done, 1 skipped, 1 event". */
function earlierSaid(items: readonly CalendarItem[], skipped: ReadonlySet<string>): string {
  const count = { done: 0, skipped: 0, event: 0, other: 0 }
  for (const item of items) count[endedAs(item, skipped)] += 1
  return [count.done > 0 && `${count.done} done`, count.skipped > 0 && `${count.skipped} skipped`, count.event > 0 && plural(count.event, "event"), count.other > 0 && `${count.other} other`]
    .filter(Boolean).join(", ")
}

interface Reading {
  data: CalendarWire
  today: string
  nowMinute: number
  skipped: ReadonlySet<string>
  left: ReturnType<typeof everyDay>
  recurring: ReadonlySet<string>
  late: ReadonlySet<string>
  nameOf: (employee: string) => string
  series: readonly SeriesWire[]
}

/** Whether the thing happens every day, which a later day says in one line. */
function isEveryday(item: CalendarItem, { left, recurring }: Reading): boolean {
  // One whose order is not kept is said in full, on its own line.
  if (item.kind === "block") return item.block.todoId !== undefined && !item.block.outOfOrder && left.todoIds.has(item.block.todoId)
  if (item.kind === "preview") return left.seriesIds.has(item.preview.seriesId)
  const key = repeatingKey(item)
  return key !== undefined && recurring.has(key)
}

function isEverydayAny(entry: AnyTimeEntry, { left }: Reading): boolean {
  // What was done, or dropped, is told of its own day.
  if (entry.kind === "todo" && (entry.done || entry.dropped)) return false
  if (entry.kind === "todo" || entry.kind === "start") return left.todoIds.has(entry.todoId)
  return entry.kind === "preview" && left.seriesIds.has(entry.preview.seriesId)
}

/** Each block of these items with the id of the line they are in. */
const foldedIn = (items: readonly CalendarItem[], line: string): Map<string, string> =>
  new Map(items.flatMap((item): Array<[string, string]> => (item.kind === "block" ? [[item.block.id, line]] : [])))

/** The day as the list draws it. `items` and the rest are what is listed in full; what a line holds is in `earlier` and `everyday`. */
function listDay(model: DayModel, reading: Reading): AgendaDay {
  const { data, nowMinute, skipped } = reading
  const any = anyTimeOf(model, data, reading.series, reading.nameOf)
  const due = dueOrder(model.deadlines.filter((deadline) => !reading.late.has(deadline.todoId)))
  const day: AgendaDay = {
    kind: "day", key: model.day, day: model.day, model, events: any.filter((entry) => entry.kind === "event"), due,
    any: any.filter((entry) => entry.kind !== "event"), items: model.items, folded: new Map(),
  }
  if (model.isToday) {
    const ended = model.items.filter((item) => item.end <= nowMinute)
    if (ended.length === 0) return day
    return { ...day, items: model.items.filter((item) => item.end > nowMinute), earlier: { items: ended, said: earlierSaid(ended, skipped) }, folded: foldedIn(ended, `earlier-${model.day}`) }
  }
  const items = model.items.filter((item) => isEveryday(item, reading))
  const repeating = day.any.filter((entry) => isEverydayAny(entry, reading))
  if (items.length === 0 && repeating.length === 0) return day
  const said = [
    ...items.map((item) => ({ at: item.start, text: `${clock(item.start)} ${cardText(item, data).title}` })),
    ...repeating.map((entry) => ({ at: -1, text: entry.title })),
  ].sort((a, b) => a.at - b.at).map(({ text }) => text)
  return {
    ...day, items: model.items.filter((item) => !items.includes(item)), any: day.any.filter((entry) => !repeating.includes(entry)),
    everyday: { items, any: repeating, said: `Every day: ${said.join(", ")}` }, folded: foldedIn(items, `every-${model.day}`),
  }
}

const hasContent = (day: AgendaDay): boolean =>
  day.events.length + day.due.length + day.any.length + day.items.length > 0 || day.earlier !== undefined || day.everyday !== undefined

/** What a day off is called on its line. */
export const offOf = (model: Pick<DayModel, "override" | "timeOff">): string | undefined => (isDayOff(model) ? offName(model.timeOff) ?? NO_TASKS : undefined)

/* ── The list ───────────────────────────────────────────────────────────────── */

/** The last day anything was planned for, or undefined: after it the list holds only what has a date or a time of its own. */
function lastPlanned(data: CalendarWire, zone: string, today: string): string | undefined {
  const days = data.blocks.filter((block) => block.source === "placer" || block.source === "run").map((block) => zoned(block.start, zone).day)
  const latest = days.reduce<string | undefined>((best, day) => (best === undefined || day > best ? day : best), undefined)
  return latest !== undefined && latest >= today ? latest : undefined
}

/** How many days in a row are said as one line with the range. */
const RANGE_FROM = 3

/**
 * Every day the list is made of, from the Monday of this week to the last day read: the weeks the list begins in are counted from their
 * Monday, as Month counts them, so a stand-up is every day by the same measure. This is most of what planning costs, and it does not
 * depend on what time it is, so a caller that plans each minute keeps it.
 */
export function dayModels(data: CalendarWire, today: string, zone: string, last: string): DayModel[] {
  const slice = slicer(data)
  const models: DayModel[] = []
  for (let day = mondayOf(today); day <= last; day = addDays(day, 1)) models.push(dayModel(slice(day), day, zone, today))
  return models
}

export function agendaPlan(input: AgendaInput): AgendaPlan {
  const { data, series, today, zone, now, last } = input
  const nowMinute = zoned(now, zone).minute
  const models = input.models ?? dayModels(data, today, zone, last)
  const { rows: overdue, listed } = overdueRows(data, series, now)
  const reading: Reading = {
    data, today, nowMinute, series, nameOf: input.nameOf, left: everyDay(series), recurring: everydayEvents(models, repeatingKey),
    skipped: new Set(series.flatMap((one) => one.occurrences.filter((occurrence) => occurrence.outcome === "skipped" || occurrence.outcome === "skipped_by_person").map((occurrence) => occurrence.todoId))),
    // The Todos the Overdue section lists are not under Due again.
    late: listed,
  }
  const entries: AgendaEntry[] = []
  if (overdue.length > 0) entries.push({ kind: "overdue", key: "overdue", rows: overdue })
  let empty: string[] = []
  const flush = () => {
    if (empty.length >= RANGE_FROM) entries.push({ kind: "quiet", key: `quiet-${empty[0]}`, first: empty[0]!, last: empty[empty.length - 1]! })
    else for (const day of empty) entries.push({ kind: "quiet", key: `quiet-${day}`, first: day, last: day })
    empty = []
  }
  for (const model of models.slice(models.findIndex((one) => one.day === today))) {
    const day = listDay(model, reading)
    const off = offOf(model)
    if (hasContent(day)) {
      flush()
      entries.push(day)
    } else if (off !== undefined) {
      flush()
      entries.push({ kind: "quiet", key: `quiet-${model.day}`, first: model.day, last: model.day, off })
    } else empty.push(model.day)
  }
  flush()
  const planned = lastPlanned(data, zone, today)
  const at = planned === undefined ? -1 : entries.findLastIndex((entry) => entry.kind === "day" && entry.day <= planned)
  if (at >= 0 && at < entries.length - 1) entries.splice(at + 1, 0, { kind: "plan-end", key: "plan-end", day: planned! })
  return { entries }
}

/** The first day an entry holds, and the last. */
export const spanOf = (entry: AgendaEntry, today: string): { first: string; last: string } =>
  (entry.kind === "day" ? { first: entry.day, last: entry.day } : entry.kind === "quiet" ? { first: entry.first, last: entry.last } : { first: today, last: today })

const holdsDays = (entry: AgendaEntry): boolean => entry.kind === "day" || entry.kind === "quiet"

/** The first line from `index` on whose days all come after `after`, or undefined when what has been read ends first. */
export function indexAfter(entries: readonly AgendaEntry[], index: number, after: string, today: string): number | undefined {
  const found = entries.findIndex((entry, at) => at >= index && holdsDays(entry) && spanOf(entry, today).first > after)
  return found === -1 ? undefined : found
}

/** Where a day is in the list: the first entry that reaches it, or the last entry before it when nothing lies on it. */
export function indexOfDay(entries: readonly AgendaEntry[], day: string, today: string): number {
  const found = entries.findIndex((entry) => holdsDays(entry) && spanOf(entry, today).last >= day)
  return found === -1 ? Math.max(0, entries.length - 1) : found
}
