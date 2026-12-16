import type { CalendarWire, SeriesWire } from "@/lib/calendar-api"
import { busyName } from "../labels"
import { cardText, type Tone } from "../grid/card-text"
import { dayModel, isDayOff, type CalendarItem, type DayModel, type MonthGrid } from "../model"
import { clock } from "../time"
import { Flag, Globe, Moon, Repeat, type IconComponent } from "@/components/ui/icon"

/* The Month view's cells (plan call C73): what a day shows of itself in a few lines, and "N more" for the rest. */

/** Lines a cell holds. When there are more, the last of them is "N more" and takes a line's place. */
export const MONTH_LINES = 4

export type MonthLineKind = "deadline" | "off" | "work" | "event"

export interface MonthLine {
  key: string
  kind: MonthLineKind
  title: string
  /** Only an event has a time, because work can move. */
  time?: string
  icon: IconComponent
  tone: Tone | "deadline" | "late" | "off"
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
  /** A deadline that will be missed is on this day. */
  late: boolean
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

type Late = { state?: string | null }
const isLate = (deadline: Late): boolean => deadline.state === "will_miss" || deadline.state === "missed"

/** Deadlines first, the ones that will be missed before the others. */
function deadlineLines(day: DayModel): MonthLine[] {
  return [...day.deadlines]
    .sort((a, b) => Number(isLate(b)) - Number(isLate(a)) || Number(b.dateOnly) - Number(a.dateOnly) || a.dueAt.localeCompare(b.dueAt))
    .map((deadline) => {
      const late = isLate(deadline)
      return {
        key: `deadline-${deadline.todoId}`, kind: "deadline", title: deadline.title, icon: Flag, tone: late ? "late" : "deadline",
        label: [`Deadline: ${deadline.title}`, late && "will be missed"].filter(Boolean).join(", "),
      } satisfies MonthLine
    })
}

function offLine(day: DayModel): MonthLine[] {
  if (!isDayOff(day)) return []
  const title = day.timeOff[0] ? busyName(day.timeOff[0]) : "No tasks"
  return [{ key: `off-${day.day}`, kind: "off", title, icon: Moon, tone: "off", label: title }]
}

type Ordered = MonthLine & { at: number }
type EveryDay = ReturnType<typeof everyDay>

const lineOf = (item: CalendarItem, data: CalendarWire, kind: MonthLineKind, time?: string): Ordered => {
  const text = cardText(item, data.blocks)
  return { key: item.key, kind, title: text.title, icon: text.icon, tone: text.tone, ...(time ? { time } : {}), label: [text.title, time].filter(Boolean).join(", "), at: item.start }
}

/** A Todo in several blocks is one line a day, and what happens every day is left out. */
function workItems(day: DayModel, data: CalendarWire, left: EveryDay): Ordered[] {
  const seen = new Set<string>()
  return day.items.flatMap((item): Ordered[] => {
    if (item.kind !== "block") return []
    const owner = item.block.todoId ?? item.block.id
    if (seen.has(owner) || left.todoIds.has(owner)) return []
    seen.add(owner)
    return [lineOf(item, data, "work")]
  })
}

/** Events, which have a time: a Google event, or a Fixed event. Blocked time is not work or an event, and is left out. */
function eventItems(day: DayModel, data: CalendarWire): Ordered[] {
  return day.items
    .filter((item) => item.kind === "external" || (item.kind === "busy" && item.busy.kind === "event"))
    .map((item) => lineOf(item, data, "event", clock(item.start)))
}

/** A repeat to come at a fixed time is a line of its day, unless it comes every day. */
function previewItems(day: DayModel, data: CalendarWire, left: EveryDay): Ordered[] {
  return day.items.flatMap((item) => (item.kind === "preview" && !left.seriesIds.has(item.preview.seriesId) ? [lineOf(item, data, "work")] : []))
}

/** What has no time to be put at, and comes before what has one: a repeat with no hour, and an event that lasts all day. */
function untimedItems(day: DayModel, left: EveryDay): Ordered[] {
  const repeats = day.anyTime.filter((preview) => !left.seriesIds.has(preview.seriesId)).map((preview): Ordered => {
    const title = preview.title || "Repeating Todo"
    return { key: `any-${preview.seriesId}-${preview.date}`, kind: "work", title, icon: Repeat, tone: "preview", label: `${title}, repeating, any time`, at: -1 }
  })
  const events = day.allDay.map((event): Ordered => {
    const title = event.title ?? "Busy"
    return { key: event.id, kind: "event", title, icon: Globe, tone: "busy", label: `${title}, all day`, at: -1 }
  })
  return [...repeats, ...events]
}

/** Work and events in order. */
function workLines(day: DayModel, data: CalendarWire, left: EveryDay): MonthLine[] {
  return [...untimedItems(day, left), ...workItems(day, data, left), ...eventItems(day, data), ...previewItems(day, data, left)]
    .sort((a, b) => a.at - b.at)
    .map(({ at: _at, ...line }) => line)
}

export interface MonthReading {
  zone: string
  today: string
  series: readonly SeriesWire[]
  defaultScheduleId?: string | null
}

export function monthCells(data: CalendarWire, grid: MonthGrid, { zone, today, series, defaultScheduleId }: MonthReading): MonthCell[] {
  const left = everyDay(series)
  return grid.days.map((day) => {
    const model = dayModel(data, day, zone, today, defaultScheduleId)
    const lines = [...deadlineLines(model), ...offLine(model), ...workLines(model, data, left)]
    // What does not fit is "N more", which takes the last line's place.
    const fits = lines.length <= MONTH_LINES
    const shown = fits ? lines : lines.slice(0, MONTH_LINES - 1)
    return {
      day, inMonth: day.slice(0, 7) === grid.month.slice(0, 7), isToday: model.isToday, lines, shown, more: lines.length - shown.length,
      late: model.deadlines.some(isLate), count: lines.length,
    }
  })
}
