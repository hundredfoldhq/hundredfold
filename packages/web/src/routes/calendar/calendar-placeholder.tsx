import { Calendar } from '@/components/ui/icon'

/** What the calendar draws where the instance has it off. */
export function CalendarPlaceholder() {
  return (
    <div data-calendar-placeholder="off" className="flex flex-col items-center gap-2 rounded-[var(--radius-lg)] bg-surface-secondary px-4 py-10 text-center">
      <Calendar aria-hidden className="size-6 text-[var(--text-secondary)]" />
      <p className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Calendar is off</p>
      <p className="max-w-[44ch] text-balance text-[length:var(--text-footnote)] text-[var(--text-secondary)]">It is turned off for this instance. To turn it on, remove calendar.enabled: false from config.yaml.</p>
    </div>
  )
}
