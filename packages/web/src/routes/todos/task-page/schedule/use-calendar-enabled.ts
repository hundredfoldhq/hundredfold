import { useQuery } from "@tanstack/react-query"
import { api } from "@/lib/api"

/** Whether the instance has the calendar on. Read through the query cache, so every open Todo shares one answer;
 *  a read that fails, or has not come back, leaves the rail as it is with the calendar off. */
export function useCalendarEnabled(): boolean {
  const { data } = useQuery({
    queryKey: ["features", "calendar"],
    queryFn: async () => (await api.getFeatures()).calendarEnabled === true,
    staleTime: 60_000,
    retry: false,
  })
  return data === true
}
