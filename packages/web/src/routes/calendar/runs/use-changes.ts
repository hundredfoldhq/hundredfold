import { useQuery } from "@tanstack/react-query"
import { listChanges, type ChangeSourceWire, type RecentChangeWire } from "@/lib/calendar-api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { CALENDAR_KEY } from "../use-calendar"

/** The most the gateway gives at once. */
const PAGE = 200
const BY_HAND: readonly ChangeSourceWire[] = ["web", "tool", "api"]

/**
 * The newest changes, and behind them the older ones people and employees made. The planner may write a whole page of
 * moves in a day, and what somebody can undo must not be lost under them.
 */
async function readChanges(owner: string | undefined): Promise<RecentChangeWire[]> {
  const pages = await Promise.all([undefined, ...BY_HAND].map((source) => listChanges(owner, PAGE, source)))
  const byId = new Map(pages.flatMap(({ changes }) => changes).map((change) => [change.id, change]))
  // The sort is stable, so what one pass wrote at one instant stays in the order it was given.
  return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at))
}

/** Read again, as the runs are, when the gateway says the calendar changed. */
export function useChanges(owner: string | undefined) {
  return useQuery({
    queryKey: [...CALENDAR_KEY, owner ?? null, "changes"],
    queryFn: () => readChanges(owner),
    ...TODO_QUERY_FRESHNESS,
  })
}
