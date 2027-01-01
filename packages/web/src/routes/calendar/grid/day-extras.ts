import type { CalendarWire, ExternalWire, PreviewWire, SeriesWire, StartWire } from "@/lib/calendar-api"
import { slugTitle } from "@/lib/department-name"
import { skippedBecause, type OrderEnd } from "@/lib/orders"
import { boardLook, NO_BOARD, type BoardLook } from "../board"
import { seriesTitle } from "../series/series-text"
import type { DayModel } from "../model"
import { clock, zoned } from "../time"
import { eventSub, PREVIEW_SUB, previewTitle } from "./card-text"

/* What a day holds that has no hour: repeats to come, the Todos of those whose day it is and which no block was found for
 * yet, and events that last all day. None is a deadline, so they never sit under Due. */

interface Entry {
  key: string
  title: string
  board: BoardLook
  /** What its name says after its title and board. */
  words: string
  /** What a phone's row says in place of "Any time", where there is more to say of when it happens. */
  said?: string
}

export type AnyTimeEntry =
  | (Entry & { kind: "event"; event: ExternalWire })
  | (Entry & { kind: "preview"; preview: PreviewWire })
  /** A real Todo, and so drawn as work: pale once it is done, and struck through once it was skipped with the one before it. */
  | (Entry & { kind: "todo"; todoId: string; done?: true; dropped?: true })
  /** A real Todo of a repeat that starts its employee: a line on its day at the time it starts, taking none of the person's. */
  | (Entry & { kind: "start"; todoId: string })

const ofEvent = (event: ExternalWire): AnyTimeEntry =>
  ({ kind: "event", key: event.id, title: event.title ?? "Busy", board: NO_BOARD, words: ["All day", eventSub(event)].join(", "), event })

/** Occurrences whose day it is, open or done, of repeats with no set time, that hold no block. A skipped one is not listed. */
function todosOn(day: string, data: CalendarWire, series: readonly SeriesWire[]): AnyTimeEntry[] {
  // One that starts its employee has its own line, with its time.
  const placed = new Set([...data.blocks.map((block) => block.todoId), ...(data.starts ?? []).map((start) => start.todoId)])
  return series.filter((one) => one.fixedTime === null && !one.private).flatMap((one) => one.occurrences
    .filter((occurrence) => occurrence.periodStart === day && (occurrence.closedAt === null || occurrence.outcome === "done") && !placed.has(occurrence.todoId))
    .map(({ todoId, closedAt }): AnyTimeEntry => ({
      kind: "todo", key: todoId, title: seriesTitle(one), board: boardLook(data, one.board, one.project), todoId,
      words: [todoId, "repeating", closedAt === null ? "any time" : "done"].join(", "), ...(closedAt === null ? {} : { said: "Done", done: true }),
    })))
}

/** The days' Todos of this day that were skipped because the one they must come after was (FR-031), and hold no block. */
export function droppedOn(day: string, data: CalendarWire, series: readonly SeriesWire[]): Array<{ series: SeriesWire; todoId: string; skippedFor: OrderEnd | null }> {
  const placed = new Set(data.blocks.map((block) => block.todoId))
  return series.filter((one) => !one.private).flatMap((one) => one.occurrences.flatMap(({ periodStart, todoId, skippedFor }) => (
    periodStart === day && skippedFor !== undefined && !placed.has(todoId) ? [{ series: one, todoId, skippedFor }] : []
  )))
}

const droppedEntries = (day: string, data: CalendarWire, series: readonly SeriesWire[]): AnyTimeEntry[] =>
  droppedOn(day, data, series).map(({ series: one, todoId, skippedFor }) => ({
    kind: "todo", key: todoId, title: seriesTitle(one), board: boardLook(data, one.board, one.project), todoId, dropped: true,
    words: [todoId, "repeating", skippedBecause(skippedFor)].join(", "), said: skippedBecause(skippedFor),
  }))

/** When a start happens, as a person says it: its hour, or that it comes as its day begins. */
export const startWhen = (at: string | null | undefined, zone: string): string =>
  (at ? `at ${clock(zoned(at, zone).minute)}` : "as the day begins")

/** Who a start starts: its employee by the name the app knows it by, and when it is not told, just its employee. */
const startsWho = (employee: string | null, nameOf: (employee: string) => string): string => (employee ? nameOf(employee) : "its agent")

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

function startEntry(start: StartWire, day: DayModel, data: CalendarWire, nameOf: (employee: string) => string): AnyTimeEntry {
  const starts = `starts ${startsWho(start.employee, nameOf)} ${startWhen(start.dateOnly ? null : start.at, day.zone)}`
  return {
    kind: "start", key: `start-${start.todoId}`, title: start.title || "Repeating Todo", board: boardLook(data, start.board, start.project), todoId: start.todoId,
    words: [start.todoId, "repeating", starts].join(", "), said: capital(starts),
  }
}

function previewEntry(preview: PreviewWire, data: CalendarWire, zone: string): AnyTimeEntry {
  const starts = preview.startsAt !== undefined
  const said = starts ? `starts ${startWhen(preview.startsAt, zone)}` : undefined
  return {
    kind: "preview", key: `${preview.seriesId}-${preview.date}`, title: previewTitle(preview), board: boardLook(data, preview.board, preview.project), preview,
    words: starts ? `${PREVIEW_SUB}, ${said}` : `${PREVIEW_SUB}, any time`, ...(said ? { said: capital(said) } : {}),
  }
}

/** Whatever the day holds that has no hour of its own: all-day events, repeats with no time, and the starts a repeat will make. */
export function anyTimeOf(day: DayModel, data: CalendarWire, series: readonly SeriesWire[], nameOf: (employee: string) => string = slugTitle): AnyTimeEntry[] {
  const previews = day.anyTime.map((preview) => previewEntry(preview, data, day.zone))
  const starts = day.starts.map((start) => startEntry(start, day, data, nameOf))
  return [...day.allDay.map(ofEvent), ...todosOn(day.day, data, series), ...droppedEntries(day.day, data, series), ...starts, ...previews]
}

const isStarting = (entry: AnyTimeEntry): boolean => entry.kind === "start" || (entry.kind === "preview" && entry.said !== undefined)

/** What the row is called: after what is in it when that is only events of the whole day, or only starts. */
export function anyTimeLabel(entries: readonly AnyTimeEntry[]): string {
  if (entries.length > 0 && entries.every((entry) => entry.kind === "event")) return "All day"
  return entries.length > 0 && entries.every(isStarting) ? "Starts" : "Any time"
}
