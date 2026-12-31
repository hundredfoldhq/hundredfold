import { DraftInput } from "./draft-input"
import { FieldRow } from "./shared"

type ConnectorType = "discord" | "slack" | "whatsapp" | "telegram"

/** Where each app shows an account's own id, and what it looks like. */
const HELP: Record<ConnectorType, { hint: string; placeholder: string }> = {
  slack: {
    hint: "Your member ID: your profile, then Copy member ID. Only your direct message with the app can use private memory.",
    placeholder: "U012AB3CD",
  },
  discord: {
    hint: "Your user ID: turn on Developer Mode, right-click your name, then Copy User ID. Only your direct message with the bot can use private memory.",
    placeholder: "123456789012345678",
  },
  telegram: {
    hint: "Your numeric user ID, not your @name. Only your one-to-one chat with the bot can use private memory or reach your own agents.",
    placeholder: "123456789",
  },
  whatsapp: {
    hint: "Your number as a JID, if you also write from another phone. Your note-to-self chat counts without it.",
    placeholder: "447700900000@s.whatsapp.net",
  },
}

/** The operator's own account on a connector. Committed when finished: half an ID is somebody else's. */
export function OperatorIdRow({ type, value, onCommit }: {
  type: ConnectorType
  value: string | number | null | undefined
  onCommit: (id: string | null) => void
}) {
  return (
    <FieldRow label="Your account ID" hint={HELP[type].hint}>
      <DraftInput
        value={value === null || value === undefined ? "" : String(value)}
        onCommit={(text) => onCommit(text.trim() || null)}
        placeholder={HELP[type].placeholder}
      />
    </FieldRow>
  )
}
