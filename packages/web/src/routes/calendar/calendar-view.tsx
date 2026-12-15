import { PageScaffold } from '@/components/shell/page-scaffold'
import { CALENDAR_SECTION, useShellSection } from '@/components/shell/shell-section'
import { useIsBoardMobile } from '@/routes/todos/board/phone-board'
import { CalendarPlaceholder } from './calendar-placeholder'
import { DesktopCalendar } from './desktop-calendar'
import { CalendarHeading } from './heading'
import { PhoneCalendar } from './phone/phone-calendar'
import { TurnOn } from './turn-on'
import { useCalendarOwner, useCalendarSettings } from './use-calendar'
import { useCalendarState } from './use-calendar-state'

const Bare = ({ children }: { children?: React.ReactNode }) => (
  <PageScaffold contentWidth="1080px" scrollLabel="Calendar">
    <div className="flex min-w-0 flex-col gap-2">
      <CalendarHeading />
      {children}
    </div>
  </PageScaffold>
)

/** A calendar that is on for the instance: the turn-on state until its owner has turned theirs on. */
function OnCalendar({ phone }: { phone: boolean }) {
  const { owner } = useCalendarOwner()
  const settings = useCalendarSettings(owner)
  // Without the Calendar sidebar beside it (another section, a folded column, the member app's own page) the
  // view holds the lists itself (FR-001).
  const shell = useShellSection()
  const sidebar = shell?.section === CALENDAR_SECTION && shell.calendarOpen !== false
  if (settings.data?.enabled === false) return <Bare><TurnOn owner={owner} /></Bare>
  // A failed settings read is not a calendar that is off: the view reads the calendar and says what failed.
  if (settings.isPending) return <Bare />
  return phone ? <PhoneCalendar /> : <DesktopCalendar withLists={!sidebar} />
}

/** The full calendar, as its tab shows it (a phone's too). Lazily loaded, so the chat pays for none of it
 *  until the tab opens. */
export default function CalendarView() {
  const state = useCalendarState()
  const phone = useIsBoardMobile()
  if (state === 'on') return <OnCalendar phone={phone} />
  return <Bare>{state === 'off' ? <CalendarPlaceholder /> : null}</Bare>
}
