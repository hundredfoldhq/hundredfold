import { useRef } from "react"
import { PickerPopover, PickerSheet, type PickerClose } from "../../pickers/picker-shell"
import { RailRow } from "../rail-rows"

/** One labelled value of the Schedule group, opening its picker over itself or, on a phone, as a sheet. */
export function FieldRow({ id, label, value, mark, readOnly, mobile, open, onOpenChange, autoFocusFirst = true, wrap = false, children }: {
  id: string
  label: string
  value: string
  mark?: string
  readOnly?: boolean
  mobile: boolean
  open: boolean
  onOpenChange: (open: boolean, by?: "escape") => void
  autoFocusFirst?: boolean
  /** A value too long for the row goes on a second line instead of being cut. */
  wrap?: boolean
  children: React.ReactNode
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const close: PickerClose = (by) => {
    onOpenChange(false, by)
    queueMicrotask(() => trigger.current?.focus())
  }
  const Shell = mobile ? PickerSheet : PickerPopover
  return (
    <div className="relative">
      <RailRow ref={trigger} quiet testId={`rail-schedule-${id}`} label={[label, value, mark].filter(Boolean).join(", ")} onOpen={readOnly ? undefined : () => onOpenChange(!open)} open={open}>
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2 max-[700px]:min-h-11">
          <span className="flex-none font-normal text-[var(--text-tertiary)]">{label}</span>
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={`${wrap ? "text-right" : "truncate"} tabular-nums text-[var(--text-primary)]`}>{value}</span>
            {mark && <span className="flex-none rounded-[6px] bg-[var(--fill-tertiary)] px-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">{mark}</span>}
          </span>
        </span>
      </RailRow>
      {open && !readOnly && (
        <Shell title={label} label={label} onClose={close} autoFocusFirst={autoFocusFirst} testId={`schedule-picker-${id}`}>
          {children}
        </Shell>
      )}
    </div>
  )
}
