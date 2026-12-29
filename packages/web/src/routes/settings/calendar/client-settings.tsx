import { useState } from "react"
import { Button } from "@/components/ui/button"
import { FieldRow, Section, SettingsInput, WellHint } from "../shared"

/** What the gateway sends in place of a stored secret, and keeps the secret for when it is sent back. */
const REDACTED = "***"

export interface GoogleClient {
  clientId?: string
  clientSecret?: string
}

/** The instance's own Google OAuth client. The secret is never shown again once saved (FR-067). */
export function ClientSettings({ client, onSave }: { client: GoogleClient; onSave: (next: GoogleClient) => void }) {
  const [clientId, setClientId] = useState(client.clientId ?? "")
  const [secret, setSecret] = useState("")
  const stored = Boolean(client.clientSecret)
  const complete = Boolean(clientId.trim()) && (stored || Boolean(secret.trim()))

  return (
    <Section title="Google OAuth client">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!complete) return
          onSave({ clientId: clientId.trim(), clientSecret: secret.trim() || REDACTED })
          setSecret("")
        }}
      >
        <FieldRow label="Client ID">
          <SettingsInput ariaLabel="Client ID" value={clientId} onChange={setClientId} />
        </FieldRow>
        <FieldRow label="Client secret">
          <SettingsInput
            ariaLabel="Client secret"
            type="password"
            placeholder={stored ? "Saved. Type to replace" : ""}
            value={secret}
            onChange={setSecret}
          />
        </FieldRow>
        <div className="flex justify-end py-[var(--space-2)]">
          <Button type="submit" variant="secondary" disabled={!complete}>Save client</Button>
        </div>
      </form>
      <WellHint>
        Create a Desktop app client in your own Google Cloud project and publish its consent screen. docs/calendar-google.md has
        the steps.
      </WellHint>
    </Section>
  )
}
