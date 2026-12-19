import { preloadable } from "@/lib/preloadable"

// The day grid with its lists, and the tab's view, are chunks of their own: the chat pays for neither until the calendar is
// opened. warm.ts fetches them ahead.
export const SidebarDay = preloadable(() => import("./sidebar-day"))
export const CalendarView = preloadable(() => import("./calendar-view"))
