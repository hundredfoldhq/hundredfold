import { createContext, useContext, useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { CalendarClock } from "@/components/ui/icon"
import { api } from "@/lib/api"
import { getNextBlocks, type NextBlockWire } from "@/lib/todo-schedule-api"
import { blockText } from "../task-page/schedule/planned-text"

/* Where a Todo is planned, on its board card: its next block, in the zone of the calendar it is on, and how many follow.
 * The board asks for all its cards at once; a card with none says nothing, and the reasons for having none are on the
 * Todo's page. The gateway tells a reader nothing of a calendar they may not read, so for them this is absent (plan call C62). */

const NextBlocksContext = createContext<Record<string, NextBlockWire> | null>(null)
export const NextBlocksProvider = NextBlocksContext.Provider

/** The most the gateway answers for in one read. */
const ASKED_MAX = 100

/** The next block of each of these Todos that has one, while the calendar is on. */
export function useNextBlocks(ids: readonly string[]): Record<string, NextBlockWire> | null {
  const on = useQuery({
    queryKey: ["features", "calendar"],
    queryFn: async () => (await api.getFeatures()).calendarEnabled === true,
    staleTime: 60_000,
    retry: false,
  }).data === true
  const asked = useMemo(() => [...new Set(ids)].sort().slice(0, ASKED_MAX), [ids])
  // `null` where a calendar's owner goes in the key: any calendar frame reads it again (use-query-invalidation.ts).
  const { data } = useQuery({
    queryKey: ["work-items", "calendar", null, "planned", asked.join(",")],
    queryFn: () => getNextBlocks(asked),
    enabled: on && asked.length > 0,
    staleTime: 30_000,
    retry: false,
    placeholderData: (previous) => previous,
  })
  return on ? data ?? null : null
}

export function CardPlanned({ id }: { id: string }) {
  const data = useContext(NextBlocksContext)?.[id]
  if (!data) return null
  return (
    <div
      data-testid={`board-planned-${id}`}
      title={`${data.fixed ? "At its fixed time" : "Planned"} ${blockText(data, data.timeZone)}${data.more > 0 ? `, and ${data.more} more` : ""}`}
      className="flex min-h-4 min-w-0 items-center gap-1.5 text-[calc(11px*var(--text-scale))] text-[var(--text-tertiary)]"
    >
      <CalendarClock size={11} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
      <span className="min-w-0 truncate tabular-nums">{blockText(data, data.timeZone)}</span>
      {data.more > 0 && <span className="flex-none text-[var(--text-quaternary)]">+{data.more}</span>}
    </div>
  )
}
