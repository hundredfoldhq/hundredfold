import { LargeTitleHeader } from '@/components/shell/large-title-header'
import { PageScaffold } from '@/components/shell/page-scaffold'
import { useIsBoardMobile } from '@/routes/todos/board/phone-board'
import { CalendarPlaceholder } from './calendar-placeholder'
import { todayLabel, useCalendarState } from './use-calendar-state'

/** The heading: the calendar and the day under it, or on a phone, whose bar above already names the calendar, the
 *  day itself (the phone's daily home). Off, there is no day to name. */
function heading(on: boolean, phone: boolean): { title: string; subtitle?: string } {
  if (!on) return { title: 'Calendar' }
  return phone ? { title: todayLabel('short'), subtitle: 'Today' } : { title: 'Calendar', subtitle: todayLabel() }
}

/** The full calendar, as its tab shows it (a phone's too). Lazily loaded, so the chat pays for none of it
 *  until the tab opens. */
export default function CalendarView() {
  const state = useCalendarState()
  const phone = useIsBoardMobile()
  return (
    <PageScaffold contentWidth="1080px" scrollLabel="Calendar" header={<LargeTitleHeader {...heading(state === 'on', phone)} />}>
      {state === 'pending' ? null : <CalendarPlaceholder state={state} />}
    </PageScaffold>
  )
}
