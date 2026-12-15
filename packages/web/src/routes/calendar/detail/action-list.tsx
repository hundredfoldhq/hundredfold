import { Button } from "@/components/ui/button"
import type { IconComponent } from "@/components/ui/icon"

export interface BlockAction {
  icon: IconComponent
  label: string
  /** What choosing it does, which a sheet has room to say. */
  hint: string
  run: () => void
}

/** The block's actions: a sheet lists them as thumb-sized rows, a popover sets them side by side. */
export function ActionList({ actions, sheet, disabled }: { actions: BlockAction[]; sheet: boolean; disabled: boolean }) {
  if (actions.length === 0) return null
  if (!sheet) {
    return (
      <div className="flex flex-wrap gap-1.5">
        {actions.map(({ icon: Icon, label, hint, run }) => (
          <Button key={label} variant="secondary" size="sm" title={hint} disabled={disabled} onClick={run} className="flex-auto">
            <Icon aria-hidden />
            {label}
          </Button>
        ))}
      </div>
    )
  }
  return (
    <ul className="divide-y divide-[var(--separator)] overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary">
      {actions.map(({ icon: Icon, label, hint, run }) => (
        <li key={label}>
          <button type="button" disabled={disabled} onClick={run} aria-label={label} aria-description={hint} className="focus-outline flex min-h-14 w-full items-center gap-3 px-3 py-1.5 text-left outline-none disabled:opacity-50">
            <span className="grid size-9 flex-none place-items-center rounded-[var(--radius-sm)] bg-[var(--bg)] text-[var(--text-primary)]">
              <Icon size={17} aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold text-[var(--text-primary)]">{label}</span>
              <span className="block text-[12px] text-[var(--text-secondary)]">{hint}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
