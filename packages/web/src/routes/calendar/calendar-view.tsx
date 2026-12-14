import { LargeTitleHeader } from '@/components/shell/large-title-header'
import { PageScaffold } from '@/components/shell/page-scaffold'
import { CalendarPlaceholder } from './calendar-placeholder'
import { todayLabel, useCalendarState } from './use-calendar-state'

/** The full calendar, as its tab shows it (a phone's too). Lazily loaded, so the chat pays for none of it
 *  until the tab opens. */
export default function CalendarView() {
  const state = useCalendarState()
  return (
    <PageScaffold
      contentWidth="1080px"
      scrollLabel="Calendar"
      header={<LargeTitleHeader title="Calendar" subtitle={state === 'on' ? todayLabel() : undefined} />}
    >
      {state === 'pending' ? null : <CalendarPlaceholder state={state} />}
    </PageScaffold>
  )
}
