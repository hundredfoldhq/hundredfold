import { useEffect } from "react"
import { runAfterLoad } from "@/hooks/use-idle-mount"
import { prefetchRoute } from "@/lib/route-prefetch"

/** The registered prefetch of the calendar: its code and what it reads (routes/calendar/warm.ts). */
export const warmCalendar = (): void => prefetchRoute("/calendar")

/** Where the way to the calendar is offered, it is fetched once the page has settled, so that the first press finds it there. */
export function useCalendarWarmAfterLoad(offered: boolean): void {
  useEffect(() => (offered ? runAfterLoad(warmCalendar) : undefined), [offered])
}
