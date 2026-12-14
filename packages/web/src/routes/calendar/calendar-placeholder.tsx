import { Calendar } from '@/components/ui/icon'
import type { CalendarState } from './use-calendar-state'

const COPY = {
  off: { title: 'Calendar is off', body: 'It is turned off for this instance. Set calendar.enabled to true in config.yaml to turn it on.' },
  on: { title: 'Nothing scheduled today', body: 'Work blocks and deadlines for the day show here.' },
} as const

/** What the calendar draws before it has anything to list: the calendar off, or an empty day. */
export function CalendarPlaceholder({ state }: { state: Exclude<CalendarState, 'pending'> }) {
  const { title, body } = COPY[state]
  return (
    <div data-calendar-placeholder={state} className="flex flex-col items-center gap-2 rounded-[var(--radius-lg)] bg-surface-secondary px-4 py-10 text-center">
      <Calendar aria-hidden className="size-6 text-[var(--text-secondary)]" />
      <p className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{title}</p>
      <p className="max-w-[44ch] text-balance text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{body}</p>
    </div>
  )
}
