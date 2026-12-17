import type { CalendarWire, ExternalWire, PreviewWire, SeriesWire } from "@/lib/calendar-api"
import { boardLook, NO_BOARD, type BoardLook } from "../board"
import { seriesTitle } from "../series/series-text"
import type { DayModel } from "../model"
import { eventSub, PREVIEW_SUB, previewTitle } from "./card-text"

/* What a day holds that has no hour: repeats to come, the Todos of those whose day it is and which no block was found for
 * yet, and events that last all day. None is a deadline, so they never sit under Due. */

interface Entry {
  key: string
  title: string
  board: BoardLook
  /** What its name says after its title and board. */
  words: string
}

export type AnyTimeEntry =
  | (Entry & { kind: "event"; event: ExternalWire })
  | (Entry & { kind: "preview"; preview: PreviewWire })
  /** A real Todo, and so drawn as work. */
  | (Entry & { kind: "todo"; todoId: string })

const ofEvent = (event: ExternalWire): AnyTimeEntry =>
  ({ kind: "event", key: event.id, title: event.title ?? "Busy", board: NO_BOARD, words: ["All day", eventSub(event)].join(", "), event })

/** Open occurrences whose day it is, of repeats with no set time, that hold no block. */
function todosOn(day: string, data: CalendarWire, series: readonly SeriesWire[]): AnyTimeEntry[] {
  const placed = new Set(data.blocks.map((block) => block.todoId))
  return series.filter((one) => one.fixedTime === null && !one.private).flatMap((one) => one.occurrences
    .filter((occurrence) => occurrence.periodStart === day && occurrence.closedAt === null && !placed.has(occurrence.todoId))
    .map(({ todoId }): AnyTimeEntry => ({ kind: "todo", key: todoId, title: seriesTitle(one), board: boardLook(data, one.board), words: [todoId, "repeating", "any time"].join(", "), todoId })))
}

export function anyTimeOf(day: DayModel, data: CalendarWire, series: readonly SeriesWire[]): AnyTimeEntry[] {
  const previews = day.anyTime.map((preview): AnyTimeEntry => ({
    kind: "preview", key: `${preview.seriesId}-${preview.date}`, title: previewTitle(preview), board: boardLook(data, preview.board), words: `${PREVIEW_SUB}, any time`, preview,
  }))
  return [...day.allDay.map(ofEvent), ...todosOn(day.day, data, series), ...previews]
}

/** What the row is called: after what is in it when that is only events of the whole day. */
export const anyTimeLabel = (entries: readonly AnyTimeEntry[]): string =>
  (entries.length > 0 && entries.every((entry) => entry.kind === "event") ? "All day" : "Any time")
