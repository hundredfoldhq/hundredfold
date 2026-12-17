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
          <button key={label} type="button" title={hint} disabled={disabled} onClick={run} className="cal-bt cal-bt--soft">
            <Icon size={14} aria-hidden />
            {label}
          </button>
        ))}
      </div>
    )
  }
  return (
    <ul className="cal-sheet">
      {actions.map(({ icon: Icon, label, hint, run }) => (
        <li key={label}>
          <button type="button" disabled={disabled} onClick={run} aria-label={label} aria-description={hint} className="cal-mi disabled:opacity-50">
            <Icon size={20} aria-hidden />
            <span className="min-w-0 flex-1"><b>{label}</b><small>{hint}</small></span>
          </button>
        </li>
      ))}
    </ul>
  )
}
