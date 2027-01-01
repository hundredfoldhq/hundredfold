import { useRef } from "react"
import { PickerPopover, PickerSheet, type PickerClose } from "../../pickers/picker-shell"
import { RailRow } from "../rail-rows"

/** Short fields side by side, two to a line where the rail has room for two and one where it has not. Not `stacked`
 *  (a phone), they are left one to a row. */
export function FieldGrid({ stacked, children }: { stacked: boolean; children: React.ReactNode }) {
  if (!stacked) return <>{children}</>
  return <div data-testid="rail-field-grid" className="-mx-2 grid grid-cols-[repeat(auto-fill,minmax(max(104px,calc(50%-2px)),1fr))] items-start gap-x-1">{children}</div>
}

/** A field's name and value: at the two ends of a row, or in a `stacked` cell of the grid the name over the value. */
export function FieldText({ label, stacked, children }: { label: string; stacked?: boolean; children: React.ReactNode }) {
  return (
    <span className={`flex min-w-0 flex-1 ${stacked ? "flex-col py-1 leading-snug" : "items-center justify-between gap-2 max-[700px]:min-h-11"}`}>
      <span className={`flex-none font-normal text-[var(--text-tertiary)] ${stacked ? "text-[length:var(--text-footnote)]" : ""}`}>{label}</span>
      {children}
    </span>
  )
}

function FieldValue({ value, mark, wrap, stacked }: { value: string; mark?: string; wrap: boolean; stacked: boolean }) {
  const fit = stacked ? "min-w-0 break-words" : wrap ? "text-right" : "truncate"
  return (
    <span className={`flex min-w-0 items-center gap-1.5 ${stacked ? "flex-wrap gap-y-0" : ""}`}>
      <span className={`${fit} tabular-nums text-[var(--text-primary)]`}>{value}</span>
      {mark && <span className="flex-none rounded-[6px] bg-[var(--fill-tertiary)] px-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">{mark}</span>}
    </span>
  )
}

/** One labelled value of the Schedule group, opening its picker over itself or, on a phone, as a sheet. */
export function FieldRow({ id, label, value, mark, readOnly, mobile, open, onOpenChange, autoFocusFirst = true, wrap = false, stacked = false, children }: {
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
  /** A cell of a `FieldGrid`. Its value is never cut: it has the line to itself and takes another if it needs one. */
  stacked?: boolean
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
      <RailRow ref={trigger} quiet cell={stacked} testId={`rail-schedule-${id}`} label={[label, value, mark].filter(Boolean).join(", ")} onOpen={readOnly ? undefined : () => onOpenChange(!open)} open={open}>
        <FieldText label={label} stacked={stacked}>
          <FieldValue value={value} mark={mark} wrap={wrap} stacked={stacked} />
        </FieldText>
      </RailRow>
      {open && !readOnly && (
        <Shell title={label} label={label} onClose={close} autoFocusFirst={autoFocusFirst} testId={`schedule-picker-${id}`}>
          {children}
        </Shell>
      )}
    </div>
  )
}
