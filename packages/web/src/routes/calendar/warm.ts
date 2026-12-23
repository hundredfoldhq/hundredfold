import type { QueryClient } from "@tanstack/react-query"
import { browserTimeZone } from "@/lib/todo-dates"
import { CalendarView, SidebarDay } from "./chunks"
import { readBounds } from "./model"
import { todayIn } from "./time"
import { calendarRead, calendarSettingsRead } from "./use-calendar"
import { seriesRead } from "./use-series"

/**
 * Fetches what the Calendar section and its tab draw: their code, and the three reads they open on, all at once. Left to the
 * views, each starts when the one before it has come (the workspace, the section's code, the calendar, its lists), and the
 * calendar's reads stand behind every other read the workspace makes as it opens. A view mounted while these are on their way
 * waits for them rather than asking too. One mounted after the socket's first connect has marked them stale
 * (use-query-invalidation.ts) shows them and reads again: they may have missed a change made before it opened. The day is the
 * browser's, as it is for the views until the person's zone is read.
 */
export async function warmCalendar(qc: QueryClient): Promise<void> {
  await Promise.all([
    qc.prefetchQuery(calendarRead(undefined, readBounds(todayIn(browserTimeZone(), Date.now())))),
    qc.prefetchQuery(calendarSettingsRead(undefined)),
    qc.prefetchQuery(seriesRead(undefined)),
    SidebarDay.preload(),
    CalendarView.preload(),
  ])
}
