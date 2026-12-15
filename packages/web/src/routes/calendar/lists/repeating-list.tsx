import { Repeat } from "@/components/ui/icon"
import { Section } from "./section"

/** A repeating Todo as the list shows it. */
export interface RepeatingItem {
  id: string
  title: string
  kind: "must_do" | "skippable"
  /** How often, how long, and what becomes of a missed one. */
  detail: string
}

const KIND = { must_do: "Must-do", skippable: "Skippable" } as const

/** Draws nothing until there are series to list; the series routes are not part of this view's data yet. */
export function RepeatingList({ items }: { items: RepeatingItem[] }) {
  if (items.length === 0) return null
  return (
    <Section icon={Repeat} title="Repeating" count={items.length}>
      {items.map((item) => (
        <li key={item.id} className="min-w-0 rounded-[var(--radius-sm)] bg-[var(--bg)] px-2 py-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[12.5px] text-[var(--text-primary)]">{item.title}</span>
            <span className="flex-none rounded-full bg-[var(--fill-tertiary)] px-1.5 text-[11px] font-semibold text-[var(--text-primary)]">{KIND[item.kind]}</span>
          </span>
          <span className="block truncate text-[11.5px] text-[var(--text-secondary)]">{item.detail}</span>
        </li>
      ))}
    </Section>
  )
}
