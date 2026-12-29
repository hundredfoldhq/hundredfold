import { useQuery } from "@tanstack/react-query"
import { api, type DepartmentSummaryWire, type WorkItemStatusWire } from "@/lib/api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { EXCEPTION_STATUSES, PIPELINE_STATUSES } from "../status-scope"

const OPEN_STATUSES: readonly WorkItemStatusWire[] = [...PIPELINE_STATUSES, ...EXCEPTION_STATUSES]

/** Open counts for the switcher menu rows, fetched lazily when the menu opens
 *  (one limit-1 query per scope; `totals` carries the truth). */
export function useBoardMenuCounts(departments: DepartmentSummaryWire[] | undefined, enabled: boolean) {
  const slugs = (departments ?? []).map((d) => d.slug)
  return useQuery({
    queryKey: ["work-items", "board-menu-counts", slugs.join(",")],
    enabled: enabled && departments !== undefined,
    ...TODO_QUERY_FRESHNESS,
    queryFn: async (): Promise<{ everything: number; byDepartment: Record<string, number> }> => {
      const openOf = (totals: Partial<Record<WorkItemStatusWire, number>> | undefined): number =>
        OPEN_STATUSES.reduce((sum, s) => sum + (totals?.[s] ?? 0), 0)
      const [everything, ...perDept] = await Promise.all([
        api.listWorkItems({ rootsOnly: true, limit: 1 }),
        ...slugs.map((slug) => api.listWorkItems({ department: slug, rootsOnly: true, limit: 1 })),
      ])
      const byDepartment: Record<string, number> = {}
      slugs.forEach((slug, i) => {
        byDepartment[slug] = openOf(perDept[i].totals)
      })
      return { everything: openOf(everything.totals), byDepartment }
    },
  })
}
