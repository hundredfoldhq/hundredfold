import { Suspense } from 'react'
import { CalendarPlaceholder } from './calendar-placeholder'
import { SidebarDay } from './chunks'
import { SidebarFrame, SideTop } from './sidebar-frame'
import { useCalendarState } from './use-calendar-state'

/**
 * The Calendar section's sidebar, on the same panel as the chat and consoles lists: View all and Add at the top, a week to
 * step through, a day, and its lists. It only opens things; the panes keep their tabs. Its frame is there at once.
 */
export function CalendarSidebar() {
  const state = useCalendarState()
  return (
    <aside aria-label="Calendar" data-calendar-sidebar className="cal cal-side">
      {state === 'off' ? <><SideTop /><CalendarPlaceholder /></> : <Suspense fallback={<SidebarFrame />}><SidebarDay /></Suspense>}
    </aside>
  )
}
