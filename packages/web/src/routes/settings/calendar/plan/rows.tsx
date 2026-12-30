import { useState } from "react"
import { Input } from "@/components/ui/input"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { FIELD_CLASS, FieldRow, SettingsSelect, ToggleSwitch } from "../../shared"
import { InlineMessage } from "@/components/ui/inline-message"

/* The form's rows. Each change is saved as it is made, like the rest of Settings. */

/** The choices on offer, with the file's own value among them whatever it is. */
export function withCurrent(choices: readonly number[], current: number | null): number[] {
  return current === null || choices.includes(current) ? [...choices] : [...choices, current].sort((a, b) => a - b)
}

interface NumberChoice {
  label: string
  hint?: string
  value: number
  choices: readonly number[]
  say?: (value: number) => string
  onChange: (value: number) => void
}

/** A number from a short list. Minutes unless told otherwise. */
export function NumberRow({ label, hint, value, choices, say = formatMinutes, onChange }: NumberChoice) {
  return (
    <FieldRow label={label} hint={hint}>
      <SettingsSelect
        ariaLabel={label}
        value={String(value)}
        onChange={(next) => onChange(Number(next))}
        options={withCurrent(choices, value).map((choice) => ({ value: String(choice), label: say(choice) }))}
      />
    </FieldRow>
  )
}

export function SwitchRow({ label, hint, checked, disabled, onChange }: {
  label: string
  hint?: string
  checked: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <FieldRow label={label} hint={hint}>
      <ToggleSwitch ariaLabel={label} checked={checked} disabled={disabled} onChange={onChange} />
    </FieldRow>
  )
}

/** A name from a list, or none: the first option, which stands for null. */
export function NameRow({ label, hint, none, value, names, say = (name) => name, onChange }: {
  label: string
  hint?: string
  none: string
  value: string | null
  names: readonly string[]
  say?: (name: string) => string
  onChange: (value: string | null) => void
}) {
  const shown = value === null || names.includes(value) ? names : [...names, value]
  return (
    <FieldRow label={label} hint={hint}>
      <SettingsSelect
        ariaLabel={label}
        value={value ?? ""}
        onChange={(next) => onChange(next || null)}
        options={[{ value: "", label: none }, ...shown.map((name) => ({ value: name, label: say(name) }))]}
      />
    </FieldRow>
  )
}

/** Why what was typed is not a number this setting takes, or null. */
function typedProblem(typed: string, min: number, whole: boolean): string | null {
  const number = Number(typed)
  const ok = typed.trim() !== "" && Number.isFinite(number) && number >= min && (!whole || Number.isInteger(number))
  if (ok) return null
  return whole ? `A whole number of at least ${min}` : `A number of at least ${min}`
}

/** A number typed in, saved when the field is left, with its unit beside it. */
export function TypedNumberRow({ label, hint, unit, value, min, whole, onChange }: {
  label: string
  hint?: string
  unit: string
  value: number
  min: number
  whole: boolean
  onChange: (value: number) => void
}) {
  const [typed, setTyped] = useState<string | null>(null)
  const problem = typed === null ? null : typedProblem(typed, min, whole)
  const commit = () => {
    if (typed === null || problem) return
    setTyped(null)
    if (Number(typed) !== value) onChange(Number(typed))
  }
  return (
    <FieldRow label={label} hint={hint}>
      <div className="flex items-center gap-[var(--space-2)]">
        <Input
          type="number"
          inputMode={whole ? "numeric" : "decimal"}
          step={whole ? 1 : "any"}
          min={min}
          aria-label={label}
          aria-invalid={problem !== null || undefined}
          className={`${FIELD_CLASS} min-w-0 flex-1`}
          value={typed ?? String(value)}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => { if (event.key === "Enter") commit() }}
        />
        <span className="shrink-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{unit}</span>
      </div>
      {problem && <InlineMessage level="error" size="caption" className="pt-1">{problem}</InlineMessage>}
    </FieldRow>
  )
}
