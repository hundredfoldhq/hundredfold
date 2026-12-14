import { SHORTCUT_CATALOG, SHORTCUT_CATEGORY_ORDER, formatShortcutKeys } from "@/lib/shortcut-catalog"
import { Section } from "./shared"

/**
 * The reference for every keyboard shortcut the chat surface offers. Reads from
 * the same catalog the chat page binds its actions to, so this list cannot fall
 * behind what the keys actually do.
 */
export function ShortcutsSection() {
  const groups = SHORTCUT_CATEGORY_ORDER
    .map(category => ({ category, items: SHORTCUT_CATALOG.filter(s => s.category === category) }))
    .filter(group => group.items.length > 0)

  return (
    <Section title="Keyboard Shortcuts">
      <div>
        {groups.map((group) => (
          <div key={group.category} className="border-t border-[var(--separator)] pt-[var(--space-3)] first:border-t-0 first:pt-[var(--space-2)]">
            <div
              id={`shortcuts-${group.category}`}
              className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)] pb-[var(--space-1)]"
            >
              {group.category}
            </div>
            <ul aria-labelledby={`shortcuts-${group.category}`} className="list-none m-0 p-0 pb-[var(--space-2)]">
              {group.items.map(shortcut => (
                <li
                  key={shortcut.id}
                  className="flex min-h-[40px] items-center justify-between gap-[var(--space-4)] py-[var(--space-1)]"
                >
                  <span className="min-w-0 text-[length:var(--text-subheadline)] text-[var(--text-primary)]">
                    {shortcut.description}
                  </span>
                  <kbd className="shrink-0 inline-flex min-w-[28px] items-center justify-center rounded-[var(--radius-sm)] bg-surface px-[var(--space-2)] py-[var(--space-1)] font-[family-name:var(--font-mono)] text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-primary)]">
                    {formatShortcutKeys(shortcut)}
                  </kbd>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  )
}
