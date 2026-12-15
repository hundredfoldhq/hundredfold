/** The calendar's own heading, in the page's flow: it has no bar to collapse into, which would stand empty above it. */
export function CalendarHeading({ span }: { span?: string }) {
  return (
    <header className="flex items-baseline gap-3 pb-1">
      <h1 className="text-[length:var(--text-title2)] font-[var(--weight-bold)] text-[var(--text-primary)]">Calendar</h1>
      {span && <span className="text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">{span}</span>}
    </header>
  )
}
