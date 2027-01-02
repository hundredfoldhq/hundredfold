import { InlineMessage } from "@/components/ui/inline-message"
import { ToggleSwitch } from "./shared"

/** One line of a job page's Overview. */
export function OverviewRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[48px] items-center gap-3 border-t border-[var(--separator)] px-4 py-2 first:border-t-0">
      <span className="w-24 flex-none text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{label}</span>
      <span className="flex min-w-0 items-center gap-2 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
        {children}
      </span>
    </div>
  )
}

/** Why the last save of a row's setting was refused. */
export function SaveError({ error }: { error: Error | null }) {
  if (!error) return null
  return (
    <InlineMessage level="error" size="caption" as="span">
      {error.message || "Couldn't change it"}
    </InlineMessage>
  )
}

/** An Overview row for one of the job's yes-or-no settings, saying why when a save fails. */
export function SwitchRow({ label, text, note, testId, checked, onChange, error }: {
  label: string
  text: string
  /** A second, quieter line under the text. */
  note?: string
  testId: string
  checked: boolean
  onChange: (value: boolean) => void
  error: Error | null
}) {
  return (
    <OverviewRow label={label}>
      <ToggleSwitch checked={checked} onChange={onChange} label={text} />
      <span className="flex min-w-0 flex-col">
        <span data-testid={testId}>{text}</span>
        {note && <span className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{note}</span>}
      </span>
      <SaveError error={error} />
    </OverviewRow>
  )
}
