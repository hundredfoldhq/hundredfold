import { Button } from "@/components/ui/button"
import { useDraft } from "./draft-input"
import { SettingsInput } from "./shared"

/**
 * A secret kept in config.yaml. The gateway only ever sends a mask for a stored one, so the box
 * stays empty: what is typed replaces the secret, once, when the box is left or Enter pressed, and
 * an empty box keeps it. Taking the secret away is a button of its own.
 */
export function SecretInput({ value, onChange, placeholder, label }: {
  /** What the document holds: the mask, a secret typed on this page, or nothing. */
  value: string | null | undefined
  /** The new secret, or null to remove the stored one. */
  onChange: (secret: string | null) => void
  placeholder: string
  /** Names the Remove button: the row's own label is not unique on the page. */
  label: string
}) {
  const { draft, type, commit } = useDraft((text) => {
    if (text.trim()) onChange(text.trim())
  })
  const stored = Boolean(value)

  return (
    <div className="flex items-center gap-[var(--space-2)]">
      <div className="min-w-0 flex-1">
        <SettingsInput
          type="password"
          // Not the browser's saved password, which would be written over the stored secret.
          autoComplete="new-password"
          value={draft ?? ""}
          placeholder={stored ? "Saved. Type to replace" : placeholder}
          onChange={type}
          onBlur={commit}
          onEnter={commit}
        />
      </div>
      {stored && (
        <Button variant="ghost" size="xs" aria-label={`Remove saved ${label}`} onClick={() => onChange(null)}>
          Remove
        </Button>
      )}
    </div>
  )
}
