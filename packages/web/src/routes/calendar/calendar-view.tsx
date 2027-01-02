import { UnderScreenHead } from '@/components/phone-stack/screen-pending'
import { PageScaffold } from '@/components/shell/page-scaffold'
import { CALENDAR_SECTION, useShellSection } from '@/components/shell/shell-section'
import { useIsBoardMobile } from '@/routes/todos/board/phone-board'
import { CalendarPlaceholder } from './calendar-placeholder'
import { DesktopCalendar } from './desktop-calendar'
import { PhoneCalendar } from './phone/phone-calendar'
import { TurnOn } from './turn-on'
import { useCalendarOwner, useCalendarSettings } from './use-calendar'
import { useCalendarState } from './use-calendar-state'

/** What is said where there is no calendar to draw. */
const Bare = ({ children }: { children: React.ReactNode }) => (
  <UnderScreenHead>
    <PageScaffold contentWidth="1080px" scrollLabel="Calendar">
      <h1 className="sr-only">Calendar</h1>
      {children}
    </PageScaffold>
  </UnderScreenHead>
)

/** The full calendar, as its tab shows it (a phone's too). Lazily loaded, so the chat pays for none of it
 *  until the tab opens. Its frame is drawn at once: whether the calendar is off, or not turned on, is said when that is
 *  known, and until then it is taken to be on, as the way here is only offered where it is. */
export default function CalendarView() {
  const state = useCalendarState()
  const phone = useIsBoardMobile()
  const { owner } = useCalendarOwner()
  const settings = useCalendarSettings(owner, state !== 'off')
  // Without the Calendar sidebar beside it (another section, a folded column, the member app's own page) the
  // view holds the lists itself (FR-001).
  const shell = useShellSection()
  const sidebar = shell?.section === CALENDAR_SECTION && shell.calendarOpen !== false
  if (state === 'off') return <Bare><CalendarPlaceholder /></Bare>
  if (settings.data?.enabled === false) return <Bare><TurnOn owner={owner} /></Bare>
  return phone ? <PhoneCalendar /> : <DesktopCalendar withLists={!sidebar} />
}
