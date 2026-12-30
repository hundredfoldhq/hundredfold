import { createContext, useContext, useId } from "react"
import { ChevronDownIcon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { ToggleSwitch as UiToggleSwitch } from "@/components/ui/toggle-switch"
import { cn } from "@/lib/utils"
import { InlineMessage } from "@/components/ui/inline-message"

// ---------------------------------------------------------------------------
// A settings group: its heading, then a well of field rows
// ---------------------------------------------------------------------------

export function Section({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="mb-[var(--space-8)]">
      <h2 className="px-[var(--space-2)] pb-[var(--space-2)] text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
        {title}
      </h2>
      {/* A well on the tab's panel. Its field rows draw their own dividers (FieldRow). */}
      <div className="rounded-[var(--radius-lg)] bg-surface-secondary px-[var(--space-4)] py-[var(--space-1)]">
        {children}
      </div>
    </section>
  )
}

/** A labelled run of rows inside a settings well (an engine, a connector): its name as a quiet line, divided
 *  from what comes before it. The row after it draws no divider of its own, so the name heads its rows. */
export function WellSubheading({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div
      data-well-subheading
      className="flex min-h-[40px] items-center justify-between gap-[var(--space-3)] border-t border-[var(--separator)] pt-[var(--space-3)] pb-[var(--space-1)] first:border-t-0 first:pt-[var(--space-2)]"
    >
      <h3 className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">{children}</h3>
      {action}
    </div>
  )
}

/** A note under the row it explains, inside the same well. */
export function WellHint({ children }: { children: React.ReactNode }) {
  return (
    <p className="-mt-[var(--space-1)] pb-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
      {children}
    </p>
  )
}

/** A stacked row in a settings well, for a control too wide to sit beside its label (a picker, a list, a field
 *  with a note under it). Divided from its neighbours the way a FieldRow is. */
export function FieldBlock({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-[var(--space-2)] border-t border-[var(--separator)] py-[var(--space-3)] first:border-t-0 [[data-well-subheading]+&]:border-t-0 [[data-well-subheading]+&]:pt-[var(--space-1)]", className)}>
      {children}
    </div>
  )
}

/** The field's phone floor: a thumb needs 40px, and from md up the field's own 34px does. */
export const FIELD_CLASS = "min-h-[40px] md:min-h-0"

/** The id a `FieldRow` puts on its label, so the control the row labels can
 *  carry the same id and the two are associated. `SettingsSelect` and
 *  `SettingsInput` take it; the settings `ToggleSwitch` does not, because the
 *  HeroUI switch already wraps its input in a label element and a second one
 *  would be two labels for the same control. */
const FieldRowControlId = createContext<string | null>(null)

function useFieldRowControlId(): string | undefined {
  return useContext(FieldRowControlId) ?? undefined
}

export function FieldRow({
  label,
  hint,
  children,
}: {
  label: string
  /** A quiet line under the label, saying what the setting does. */
  hint?: React.ReactNode
  children: React.ReactNode
}) {
  const controlId = `field-${useId()}`
  return (
    <div
      className="flex min-h-[52px] flex-col items-stretch justify-center gap-[var(--space-2)] border-t border-[var(--separator)] py-[var(--space-2)] first:border-t-0 [[data-well-subheading]+&]:border-t-0 sm:flex-row sm:items-center sm:justify-between sm:gap-[var(--space-4)]"
    >
      {/* A real label for the row's control: the control takes this id through
          the context below, so clicking the words focuses the field. On a switch
          row the id goes unclaimed — see the context. */}
      <label
        htmlFor={controlId}
        className={cn("text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]", hint ? "min-w-0" : "shrink-0")}
      >
        {label}
        {hint && <span className="block text-[length:var(--text-caption1)] font-normal text-[var(--text-tertiary)]">{hint}</span>}
      </label>
      <div className="min-w-0 w-full sm:w-[240px] sm:shrink-0">
        <FieldRowControlId.Provider value={controlId}>{children}</FieldRowControlId.Provider>
      </div>
    </div>
  )
}

/** A quiet line under a field, saying what its value means. */
export function FieldNote({ children }: { children: React.ReactNode }) {
  return <p className="pt-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{children}</p>
}

/** Why what was typed in a field has not been saved, under that field. */
export function FieldRefusal({ children }: { children: React.ReactNode }) {
  return <InlineMessage level="error" size="caption" className="pt-[var(--space-1)]">{children}</InlineMessage>
}

export function SettingsInput({
  value,
  onChange,
  type = "text",
  placeholder,
  disabled = false,
  min,
  ariaLabel,
  onBlur,
  onEnter,
  autoComplete,
}: {
  value: string
  onChange: (v: string) => void
  autoComplete?: string
  type?: string
  placeholder?: string
  disabled?: boolean
  min?: number
  ariaLabel?: string
  onBlur?: () => void
  onEnter?: () => void
}) {
  const fieldId = useFieldRowControlId()
  return (
    <Input
      id={fieldId}
      type={type}
      autoComplete={autoComplete}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      // Enter that ends an input method's composition is not the reader's Enter.
      onKeyDown={onEnter && ((e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) onEnter() })}
      placeholder={placeholder}
      disabled={disabled}
      min={min}
      aria-label={ariaLabel}
      className={FIELD_CLASS}
    />
  )
}

export function SettingsSelect({
  value,
  onChange,
  options,
  ariaLabel,
  onBlur,
}: {
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string; disabled?: boolean }[]
  /** Required: a `<select>` shows only its chosen option, not what it is for, so
   *  an omitted name leaves a screen reader reading bare menu options. */
  ariaLabel: string
  onBlur?: () => void
}) {
  const fieldId = useFieldRowControlId()
  return (
    <span className="relative block w-full">
      <select
        id={fieldId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        aria-label={ariaLabel}
        className="select__trigger min-h-[40px] w-full cursor-pointer appearance-none pe-8 text-[length:var(--text-footnote)] md:min-h-0"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      {/* The chevron sits over the select, so a press on it must reach the select; HeroUI pads the end only for an indicator inside the trigger, hence `pe-8` above. */}
      <ChevronDownIcon aria-hidden className="select__indicator pointer-events-none size-4" />
    </span>
  )
}

export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  /** Required: a `role="switch"` control carries no text of its own, so an
   *  omitted name leaves a screen reader announcing it as bare "switch". */
  ariaLabel: string
  /** A switch mid-write: not clickable and not keyboard-toggleable either. */
  disabled?: boolean
}) {
  return <UiToggleSwitch checked={checked} onChange={onChange} label={ariaLabel} disabled={disabled} />
}
