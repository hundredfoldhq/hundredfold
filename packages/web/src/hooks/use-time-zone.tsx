import { createContext, useContext } from "react"
import { useQuery } from "@tanstack/react-query"
import { get } from "@/lib/api"
import { browserTimeZone } from "@/lib/todo-dates"

const TimeZoneContext = createContext<string | null>(null)

export const TIME_ZONE_QUERY_KEY = ["time-zone"] as const

/**
 * Reads the signed-in person's time zone once for the whole app (FR-011): the one the gateway reads a time without
 * an offset in. It does not wait on the calendar switch. A member's request is answered by the member route
 * (lib/member-source.ts).
 */
export function TimeZoneProvider({ children }: { children: React.ReactNode }) {
  const { data } = useQuery({
    queryKey: TIME_ZONE_QUERY_KEY,
    queryFn: async () => (await get<{ timeZone?: string }>("/api/account/time-zone")).timeZone ?? null,
    staleTime: 5 * 60_000,
    retry: false,
  })
  return <TimeZoneContext.Provider value={data ?? null}>{children}</TimeZoneContext.Provider>
}

/** The user's time zone; the browser's until the gateway answers, or from a gateway that has none to give. */
export function useTimeZone(): string {
  return useContext(TimeZoneContext) ?? browserTimeZone()
}
