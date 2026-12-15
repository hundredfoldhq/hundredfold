import { useMemo } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { getSeries, type OccurrenceWire, type SeriesWire } from "@/lib/calendar-api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { CALENDAR_KEY } from "./use-calendar"

/** The owner's repeating Todos, under the calendar's key so a change to a Todo or a series reads them again. */
export function useSeries(owner: string | undefined, enabled = true) {
  return useQuery({
    queryKey: [...CALENDAR_KEY, owner ?? null, "series"],
    queryFn: async () => (await getSeries(owner)).series,
    ...TODO_QUERY_FRESHNESS,
    enabled,
    placeholderData: keepPreviousData,
    // Periods start and fall due as time passes, with nothing written to say so.
    refetchInterval: 5 * 60_000,
  })
}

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
