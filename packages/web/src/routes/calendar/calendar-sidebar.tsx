import { lazy, Suspense } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Calendar, ChevronRight } from '@/components/ui/icon'
import { Button } from '@/components/ui/button'
import { openTabFromLink } from '@/components/nav-surface'
import { CALENDAR_TAB_HREF } from '@/lib/todos-tab-entry'
import { CalendarPlaceholder } from './calendar-placeholder'
import { useCalendarState } from './use-calendar-state'

// The day grid and the lists are their own chunk: the chat pays for none of them until the section opens.
const SidebarDay = lazy(() => import('./sidebar-day'))

/**
 * The Calendar section's sidebar, on the same panel as the chat and consoles lists: a day, its lists, and View all
 * pinned under them, which opens or focuses the calendar's tab. It only opens things; the panes keep their tabs.
 */
export function CalendarSidebar() {
  const state = useCalendarState()
  const navigate = useNavigate()
  return (
    <aside aria-label="Calendar" data-calendar-sidebar className="flex h-full min-w-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 pt-3">
        {state === 'off' ? <CalendarPlaceholder /> : null}
        {state === 'on' ? <Suspense fallback={null}><SidebarDay /></Suspense> : null}
      </div>
      <footer className="border-t border-[var(--separator)] p-2">
        <Button asChild variant="secondary" className="w-full">
          <Link to={CALENDAR_TAB_HREF} onClick={(event) => openTabFromLink(event, () => void navigate('/calendar'))} aria-label="View all: open the Calendar tab">
            <Calendar aria-hidden />
            <span className="flex-1 text-center">View all</span>
            <ChevronRight aria-hidden />
          </Link>
        </Button>
      </footer>
    </aside>
  )
}
