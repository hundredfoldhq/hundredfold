import { lazy, Suspense, useEffect } from 'react'
import { runAfterLoad } from '@/hooks/use-idle-mount'
import { CalendarPlaceholder } from './calendar-placeholder'
import { SidebarFrame, SideTop } from './sidebar-frame'
import { useCalendarState } from './use-calendar-state'

// The day grid and the lists are their own chunk: the chat pays for none of them until the section opens.
const loadSidebarDay = () => import('./sidebar-day')
const SidebarDay = lazy(loadSidebarDay)

/** Fetches what the section draws, and the tab that View all opens, before either is asked for. */
export function preloadCalendar(): void {
  void loadSidebarDay().catch(() => {})
  void import('./calendar-view').catch(() => {})
}

/**
 * The Calendar section's sidebar, on the same panel as the chat and consoles lists: View all and Add at the top, a week to
 * step through, a day, and its lists. It only opens things; the panes keep their tabs. Its frame is there at once.
 */
export function CalendarSidebar() {
  const state = useCalendarState()
  useEffect(() => runAfterLoad(preloadCalendar), [])
  return (
    <aside aria-label="Calendar" data-calendar-sidebar className="cal cal-side">
      {state === 'off' ? <><SideTop /><CalendarPlaceholder /></> : <Suspense fallback={<SidebarFrame />}><SidebarDay /></Suspense>}
    </aside>
  )
}
