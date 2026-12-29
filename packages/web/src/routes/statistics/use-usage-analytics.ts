import { keepPreviousData, useQuery } from "@tanstack/react-query"
import type { UsageAnalytics } from "@hundredfold/usage-analytics-wire"
import { get } from "@/lib/api"

/**
 * The one request that feeds the whole screen, keyed on the query string it sends, so a filter change is one request
 * and every tile and chart reads the same answer. The previous answer stays on screen while the next loads
 * (`isPlaceholderData`), and a refused or failed request is an error with a retry, not a retry loop.
 */
export function useUsageAnalytics(query: string | null) {
  return useQuery({
    queryKey: ["usage-analytics", query],
    queryFn: ({ signal }) => get<UsageAnalytics>(`/api/usage/analytics?${query}`, { signal }),
    enabled: query !== null,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    // The app's default is never to refetch on mount, which would show a figure from a while ago as today's.
    refetchOnMount: true,
    retry: false,
  })
}
