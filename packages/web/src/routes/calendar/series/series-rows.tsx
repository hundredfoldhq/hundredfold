import { PickerPopover, PickerSheet, type PickerClose } from "@/routes/todos/pickers/picker-shell"
import { RailRow } from "@/routes/todos/task-page/rail-rows"
import { ToggleSwitch } from "@/routes/settings/shared"

/* The rows of a repeating Todo's rail that the Todo rail writes out by hand: the same row, and the same shell for its picker. */

export interface RowState { id: string; mobile: boolean; open: boolean; onOpenChange: (open: boolean, by?: "escape") => void }

/** A row that shows its value alone, as Priority, Agent and Parent do on a Todo, with its picker over it or in a sheet. */
export function ValueRow({ id, mobile, open, onOpenChange, label, name, quiet, readOnly, autoFocusFirst, aside, picker, children }: RowState & {
  /** What the picker is called. */
  label: string
  /** What the row is called, which says its value too. */
  name: string
  quiet?: boolean
  readOnly?: boolean
  autoFocusFirst?: boolean
  /** A control beside the row and not in it, which is a button. */
  aside?: React.ReactNode
  picker: React.ReactNode
  children: React.ReactNode
}) {
  const close: PickerClose = (by) => onOpenChange(false, by)
  const testId = `series-picker-${id}`
  return (
    <div className="relative">
      <RailRow quiet={quiet} testId={`series-${id}`} label={name} onOpen={readOnly ? undefined : () => onOpenChange(!open)} open={open}>
        <span className="flex min-w-0 flex-1 items-center gap-2 max-[700px]:min-h-11">{children}</span>
      </RailRow>
      {aside}
      {open && !readOnly && (mobile
        ? <PickerSheet title={label} onClose={close} testId={testId}>{picker}</PickerSheet>
        : <PickerPopover label={label} onClose={close} autoFocusFirst={autoFocusFirst} testId={testId}>{picker}</PickerPopover>)}
    </div>
  )
}

const FLAT_ROW = "flex min-h-[34px] items-center justify-between gap-2 text-[length:var(--text-subheadline)] max-[700px]:min-h-11"

/** A switch, as Auto-schedule is on a Todo. */
export function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className={FLAT_ROW}>
      <span className="text-[var(--text-tertiary)]">{label}</span>
      <ToggleSwitch checked={checked} onChange={onChange} ariaLabel={label} />
    </div>
  )
}

/** A number typed straight into its row, where the other rows have their value. */
export function NumberRow({ label, value, placeholder, onChange }: { label: string; value: string; placeholder: string; onChange: (value: string) => void }) {
  return (
    <label className={FLAT_ROW}>
      <span className="flex-none text-[var(--text-tertiary)]">{label}</span>
      <input
        inputMode="numeric" aria-label={label} placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)}
        className="-my-px h-[34px] w-[112px] rounded-[var(--radius-sm)] border-0 bg-transparent pr-3 text-right font-medium tabular-nums text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-tertiary)] hover:bg-[var(--fill-quaternary)] focus:bg-[var(--fill-secondary)] max-[700px]:h-11"
      />
    </label>
  )
}

/** A quiet line under a row, for what the row cannot say by itself. */
export const RowNote = ({ children, testId }: { children: React.ReactNode; testId?: string }) => (
  <p data-testid={testId} className="pb-1 text-[11.5px] leading-snug text-[var(--text-tertiary)]">{children}</p>
)
