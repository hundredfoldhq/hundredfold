import type { ReactNode } from "react"
import { Minus, Plus } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useDraft } from "../draft-input"
import { FieldRefusal } from "../shared"

interface NumberSettingProps {
  label: string
  hint: ReactNode
  /** The number in the file; null leaves it to the host. */
  value: number | null
  /** What an unset number comes to, where that is known. */
  fallback: number | null
  min: 0 | 1
  max?: number
  /** "of 64", "minutes". */
  unit?: string
  onChange: (value: number | null) => void
}

function refusal(text: string, min: number, max: number | undefined): string | null {
  if (text.trim() === "") return null
  const number = Number(text)
  if (!Number.isInteger(number) || number < min) return `Not saved: a whole number, ${min} or more. Empty uses the default.`
  return max !== undefined && number > max ? `Not saved: this machine has ${max}.` : null
}

interface StepperProps {
  label: string
  /** The number in force here, default included; null when neither is known. */
  current: number | null
  min: number
  max: number | undefined
  onStep: (next: number) => void
  children: ReactNode
}

/** The field between two buttons that step it, within its bounds. */
function Stepper({ label, current, min, max, onStep, children }: StepperProps) {
  const step = (by: number) => {
    const next = Math.max(min, (current ?? min) + by)
    onStep(max === undefined ? next : Math.min(max, next))
  }
  const atLeast = current !== null && current <= min
  const atMost = current !== null && max !== undefined && current >= max
  return (
    <>
      <Button variant="secondary" size="icon" className="size-11" aria-label={`Fewer: ${label}`} disabled={atLeast} onClick={() => step(-1)}>
        <Minus size={16} aria-hidden />
      </Button>
      {children}
      <Button variant="secondary" size="icon" className="size-11" aria-label={`More: ${label}`} disabled={atMost} onClick={() => step(1)}>
        <Plus size={16} aria-hidden />
      </Button>
    </>
  )
}

/** One number of a host: typed, or stepped with targets a thumb can hit. Empty means the default. */
export function NumberSetting({ label, hint, value, fallback, min, max, unit, onChange }: NumberSettingProps) {
  const { draft, type, commit } = useDraft(
    (text) => onChange(text.trim() === "" ? null : Number(text)),
    (text) => refusal(text, min, max),
  )
  const objection = draft === null ? null : refusal(draft, min, max)
  return (
    <div className="flex flex-col gap-2 border-t border-[var(--separator)] py-[var(--space-3)] first:border-t-0 @min-[520px]/card:flex-row @min-[520px]/card:items-center @min-[520px]/card:justify-between @min-[520px]/card:gap-4">
      <div className="min-w-0">
        <p className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{label}</p>
        <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{hint}</p>
        {objection ? <FieldRefusal>{objection}</FieldRefusal> : null}
      </div>
      <div role="group" aria-label={label} className="flex shrink-0 items-center gap-2">
        <Stepper label={label} current={value ?? fallback} min={min} max={max} onStep={onChange}>
          <Input
            type="text"
            inputMode="numeric"
            aria-label={label}
            value={draft ?? (value ?? "").toString()}
            placeholder={(fallback ?? "None").toString()}
            onChange={(event) => type(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => { if (event.key === "Enter") commit() }}
            className="min-h-11 w-20 text-center [font-variant-numeric:tabular-nums]"
          />
        </Stepper>
        {unit ? <span className="min-w-12 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{unit}</span> : null}
      </div>
    </div>
  )
}
