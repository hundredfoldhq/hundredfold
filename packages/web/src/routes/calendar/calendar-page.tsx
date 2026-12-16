import { PageLayout } from '@/components/page-layout'
import CalendarView from './calendar-view'

/** The calendar at its own address, for a shell with no tabs to show it in (a board member's app). */
export default function CalendarPage() {
  return (
    <PageLayout>
      <CalendarView />
    </PageLayout>
  )
}
