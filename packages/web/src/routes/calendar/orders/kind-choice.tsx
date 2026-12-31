import { kindHint, KIND_WORDS, type OrderKind } from "@/lib/orders"
import { PickerRow } from "@/routes/todos/pickers/picker-shell"

const KINDS: readonly OrderKind[] = ["after", "must_after"]

/** The two settings, each with what sets it apart, where one is picked. */
export function KindChoice({ kind, later, sheet, onChange }: { kind: OrderKind; later: "todo" | "series"; sheet: boolean; onChange: (kind: OrderKind) => void }) {
  return (
    <div role="group" aria-label="Which order">
      {KINDS.map((option) => (
        <PickerRow
          key={option} role="button" sheet={sheet} testId={`order-kind-${option}`} checked={kind === option}
          label={KIND_WORDS[option]} sub={kindHint(option, later)} onSelect={() => onChange(option)}
        />
      ))}
    </div>
  )
}
