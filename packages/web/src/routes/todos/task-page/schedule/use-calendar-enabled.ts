import { queryOptions, useQuery } from "@tanstack/react-query"
import { api } from "@/lib/api"

/** Whether the instance has the calendar on, kept for as long as the page is open: asked for as the app opens
 *  (client-providers.tsx), so the first Todo opened has its Schedule fields to ask for without asking this first. */
export const calendarEnabledRead = queryOptions({
  queryKey: ["features", "calendar"],
  queryFn: async () => (await api.getFeatures()).calendarEnabled === true,
  staleTime: 60_000,
  gcTime: Infinity,
  retry: false,
})

/** Read through the query cache, so every open Todo shares one answer; a read that fails, or has not come back,
 *  leaves the rail as it is with the calendar off. */
export function useCalendarEnabled(): boolean {
  return useQuery(calendarEnabledRead).data === true
}
