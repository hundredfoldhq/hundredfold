import { useQuery } from "@tanstack/react-query"
import { getWorkGrants, getWorkHistory, type HistoryRange } from "@/lib/api-work-grants"
import { queryKeys } from "@/lib/query-keys"

/** The gateway samples its hosts every 30 seconds, so asking more often shows nothing new. A grant that changes is
 *  also pushed (`work-grants:changed`), and both reads are asked again at once (use-query-invalidation.ts). */
export const WORK_REFRESH_MS = 30_000

const LIVE = { refetchInterval: WORK_REFRESH_MS, refetchOnMount: true, staleTime: 0 } as const

export function useWorkOverview() {
  return useQuery({ queryKey: queryKeys.workGrants.overview, queryFn: ({ signal }) => getWorkGrants({ signal }), ...LIVE })
}

export function useWorkHistory(range: HistoryRange) {
  return useQuery({ queryKey: queryKeys.workGrants.history(range), queryFn: ({ signal }) => getWorkHistory(range, { signal }), ...LIVE })
}
