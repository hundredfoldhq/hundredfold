import { useState } from "react"
import { SettingsInput } from "./shared"

/** The IDs in `text`, or null when it holds something that is not one. */
function parse(text: string): number[] | undefined | null {
  if (!text.trim()) return undefined
  const entries = text.split(",").map((entry) => entry.trim()).filter(Boolean)
  return entries.length > 0 && entries.every((entry) => /^[1-9]\d*$/.test(entry)) ? entries.map(Number) : null
}

/**
 * A Telegram allow list. It keeps what is typed until the field is left, so a comma can be typed, and saves only a list
 * of IDs: an empty list lets anyone message the bot, so words that are not IDs must not turn into one.
 */
export function TelegramUserIdsInput({ value, onChange }: { value: unknown; onChange: (ids: number[] | undefined) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const invalid = draft !== null && parse(draft) === null

  return (
    <div onBlur={() => { if (!invalid) setDraft(null) }}>
      <SettingsInput
        value={draft ?? (Array.isArray(value) ? value.join(", ") : "")}
        onChange={(text) => {
          setDraft(text)
          const ids = parse(text)
          if (ids !== null) onChange(ids)
        }}
        placeholder="Telegram user IDs, comma-separated (optional)"
      />
      {invalid && (
        <p role="alert" className="pt-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">
          Not saved: user IDs are numbers, separated by commas.
        </p>
      )}
    </div>
  )
}
