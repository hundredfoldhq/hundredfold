import type { ReactNode } from "react"
import { Link } from "react-router-dom"

/**
 * The page's small shared pieces: the section heading (title, a quiet count,
 * and a control on the right), the grouped-inset surface its sections sit on,
 * and a Todo id as a link. The same idiom as the Cron detail page's Overview.
 */

export const SURFACE = "overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary"

export function SectionHeading({ id, title, count, trailing }: { id: string; title: string; count?: string; trailing?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-[var(--space-3)] gap-y-[var(--space-2)] px-2 pb-2">
      <h2 id={id} tabIndex={-1} className="flex items-baseline gap-2 outline-none text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
        {title}
        {count && <span className="text-[length:var(--text-footnote)] font-[var(--weight-regular)] tabular-nums text-[var(--text-secondary)]">{count}</span>}
      </h2>
      {trailing}
    </div>
  )
}

export function TodoLink({ id }: { id: string }) {
  return (
    <Link
      to={`/todos/${encodeURIComponent(id)}`}
      className="focus-outline inline-flex min-h-6 items-center rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] px-2 text-[length:var(--text-caption1)] font-[var(--weight-semibold)] tabular-nums text-[var(--accent-soft-foreground)] outline-none hover:bg-[var(--fill-secondary)]"
    >
      {id}
    </Link>
  )
}

export const LINK_CLASS = "focus-outline rounded-[var(--radius-sm)] font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)] outline-none hover:underline"

/** A neutral chip that reads on the inset surface: the theme's default soft
 *  chip is the surface's own grey there, so it shows as bare text. */
export const NEUTRAL_CHIP = "![--chip-bg:var(--fill-tertiary)] ![--chip-fg:var(--text-primary)]"
