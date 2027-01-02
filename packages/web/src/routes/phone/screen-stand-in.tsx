/* What stands on a screen for a view that has not drawn itself yet. A view that heads itself has its back control
 * stood in where it will draw it, so that nothing moves when it arrives. */
import type { PhoneScreen, ScreenStandIn } from '@/components/phone-stack/phone-screen'
import { ScreenSpinner } from '@/components/phone-stack/screen-pending'
import { ChevronLeft } from '@/components/ui/icon'
import type { DocTabRef } from '@/routes/chat/layout/tab-kind'
import { CrumbBack, PHONE_CRUMB_ROW } from '@/routes/todos/task-page/crumb-back'
import { TaskPageSkeleton } from '@/routes/todos/task-page/todo-skeleton'
import { PhoneNavBar } from './phone-nav-bar'

/** The calendar's top row (`.cal-ph__top`), whose styles arrive with its chunk. */
function CalendarBack({ screen }: { screen: PhoneScreen }) {
  return (
    <div className="flex-none px-4 pb-1.5 pt-[max(var(--safe-top),8px)]">
      <div className="flex min-h-[52px] items-center">
        <button type="button" data-phone-back aria-label={`Back to ${screen.backLabel}`} onClick={screen.back} className="focus-outline -ml-2 inline-flex size-11 items-center justify-center rounded-full text-[var(--text-secondary)] outline-none active:bg-[var(--fill-secondary)]">
          <ChevronLeft size={22} aria-hidden />
        </button>
      </div>
    </div>
  )
}

function headFor(doc: DocTabRef, screen: PhoneScreen) {
  if (doc.kind === 'todo') return <div className={PHONE_CRUMB_ROW}><CrumbBack label={screen.backLabel} onBack={screen.back} /></div>
  if (doc.kind === 'calendar') return <CalendarBack screen={screen} />
  return <PhoneNavBar title={null} compose={false} />
}

/** @param own whether the view heads itself. */
export function standInFor(doc: DocTabRef, own: boolean, screen: PhoneScreen): ScreenStandIn {
  const head = own && screen.depth > 0 ? headFor(doc, screen) : null
  const body = doc.kind === 'todo'
    ? <div className="flex flex-col px-4 pt-1.5"><TaskPageSkeleton mobile /></div>
    : <ScreenSpinner />
  return { head, pending: <div className="relative flex min-h-0 flex-1 flex-col">{head}{body}</div> }
}
