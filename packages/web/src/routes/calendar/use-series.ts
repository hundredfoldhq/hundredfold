import { useMemo } from "react"
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query"
import { getSeries, type OccurrenceWire, type SeriesWire } from "@/lib/calendar-api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { CALENDAR_KEY } from "./use-calendar"

type SeriesReply = Awaited<ReturnType<typeof getSeries>>

const seriesOf = (reply: SeriesReply) => reply.series
const boardsOf = (reply: SeriesReply) => reply.boards ?? []

/** The read of an owner's repeating Todos, under the calendar's key so a change to a Todo or a series reads it again. */
export const seriesRead = (owner: string | undefined) => queryOptions({
  queryKey: [...CALENDAR_KEY, owner ?? null, "series"],
  queryFn: () => getSeries(owner),
  ...TODO_QUERY_FRESHNESS,
})

function useSeriesReply<T>(owner: string | undefined, select: (reply: SeriesReply) => T, enabled = true) {
  return useQuery({
    ...seriesRead(owner),
    select,
    enabled,
    placeholderData: keepPreviousData,
    // Periods start and fall due as time passes, with nothing written to say so.
    refetchInterval: 5 * 60_000,
  })
}

/**
 * The caller's own repeating Todos that make theirs under one Todo, for its page. Under the calendar's key, so a change to a
 * series reads it again; off while the Todo has no page to show them on.
 */
export function useSeriesUnder(parentId: string, enabled = true) {
  return useQuery({
    queryKey: [...CALENDAR_KEY, null, "series", "under", parentId],
    queryFn: () => getSeries(undefined, parentId),
    select: seriesOf,
    ...TODO_QUERY_FRESHNESS,
    enabled,
    refetchInterval: 5 * 60_000,
  })
}

/** The owner's repeating Todos. */
export const useSeries = (owner: string | undefined, enabled = true) => useSeriesReply(owner, seriesOf, enabled)

/** The boards a repeating Todo of theirs may be made on, as the gateway says. */
export const useBoardsForSeries = (owner: string | undefined) => useSeriesReply(owner, boardsOf)

export interface OccurrenceInfo {
  series: SeriesWire
  occurrence: OccurrenceWire
  /** The oldest open occurrence of its series, which carries the stack's count. */
  head: boolean
}

/** Each occurrence by its Todo, so a card can say what repeating Todo it belongs to. */
export function useOccurrences(owner: string | undefined): ReadonlyMap<string, OccurrenceInfo> {
  const { data } = useSeries(owner)
  return useMemo(() => occurrenceIndex(data ?? []), [data])
}

export function occurrenceIndex(series: readonly SeriesWire[]): Map<string, OccurrenceInfo> {
  const index = new Map<string, OccurrenceInfo>()
  for (const one of series) {
    const oldestOpen = one.occurrences.find((occurrence) => occurrence.closedAt === null)
    for (const occurrence of one.occurrences) index.set(occurrence.todoId, { series: one, occurrence, head: occurrence === oldestOpen })
  }
  return index
}
