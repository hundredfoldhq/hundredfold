import { useQueries } from "@tanstack/react-query"
import { api } from "@/lib/api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { EXCEPTION_STATUSES, PIPELINE_STATUSES } from "../board/status-scope"

/** One read per ref, so no more than this many are counted at once; rows past it show no count. */
const COUNT_LIMIT = 60

/** Open top-level Todos per project ref (`<department>:-` for those in none), as a board's header counts them. */
export function useProjectCounts(refs: readonly string[]): ReadonlyMap<string, number> {
  const counted = refs.slice(0, COUNT_LIMIT)
  return useQueries({
    queries: counted.map((ref) => ({
      queryKey: ["work-items", "project-count", ref],
      ...TODO_QUERY_FRESHNESS,
      queryFn: async (): Promise<number> => {
        const { totals } = await api.listWorkItems({ department: ref, rootsOnly: true, limit: 1 })
        return [...PIPELINE_STATUSES, ...EXCEPTION_STATUSES].reduce((sum, status) => sum + (totals?.[status] ?? 0), 0)
      },
    })),
    combine: (results) => new Map(results.flatMap((result, i) => (result.data === undefined ? [] : [[counted[i]!, result.data] as const]))),
  })
}
