import type { IconComponent } from "@/components/ui/icon"

/** One of the lists under the day: a heading with its count, and the rows. */
export function Section({ icon: Icon, title, count, hint, children }: {
  icon: IconComponent
  title: string
  /** Left out while it is not known, so the heading never claims a number it does not have. */
  count?: number
  hint?: string
  children: React.ReactNode
}) {
  return (
    <section aria-label={title} className="rounded-[var(--radius-lg)] bg-surface-secondary p-2">
      <header className="flex items-center gap-1.5 px-1 pb-1.5">
        <Icon size={13} aria-hidden className="text-[var(--text-secondary)]" />
        <h3 className="text-[12px] font-semibold text-[var(--text-secondary)]">{title}</h3>
        {count !== undefined && <span className="rounded-full bg-[var(--bg)] px-1.5 text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">{count}</span>}
        {hint && <span className="ml-auto truncate text-[11px] text-[var(--text-secondary)]">{hint}</span>}
      </header>
      <ul className="flex flex-col gap-1">{children}</ul>
    </section>
  )
}
