import { COMMAND_CATEGORY_ORDER, catalogFor, currentHost, formatKeybinding, keybindingsFor } from "@/lib/commands"
import { Section } from "./shared"

/**
 * The reference for every keyboard shortcut. Reads from the same command catalog
 * the dispatcher binds keys from, so this list cannot fall behind what the keys
 * actually do. A chord reads as its keys in turn; a command with a key per host
 * shows the ones this host has.
 */
export function ShortcutsSection() {
  const host = currentHost()
  const keyed = catalogFor(host).map(meta => ({ meta, bindings: keybindingsFor(meta, host) })).filter(entry => entry.bindings.length > 0)
  const groups = COMMAND_CATEGORY_ORDER
    .map(category => ({ category, items: keyed.filter(entry => entry.meta.category === category) }))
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
              {group.items.map(({ meta, bindings }) => (
                <li
                  key={meta.id}
                  className="flex min-h-[40px] items-center justify-between gap-[var(--space-4)] py-[var(--space-1)]"
                >
                  <span className="min-w-0 text-[length:var(--text-subheadline)] text-[var(--text-primary)]">
                    {meta.title}
                  </span>
                  <span className="flex shrink-0 flex-wrap justify-end gap-[var(--space-1)]">
                    {bindings.map(binding => (
                      <kbd
                        key={formatKeybinding(binding)}
                        className="inline-flex min-w-[28px] items-center justify-center whitespace-nowrap rounded-[var(--radius-sm)] bg-surface px-[var(--space-2)] py-[var(--space-1)] font-[family-name:var(--font-mono)] text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-primary)]"
                      >
                        {formatKeybinding(binding)}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  )
}
