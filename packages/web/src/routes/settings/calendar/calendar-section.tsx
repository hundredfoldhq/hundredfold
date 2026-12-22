import { Loader2 } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { enableCalendar } from "@/lib/google-calendar-api"
import { FieldBlock, Section } from "../shared"
import { CalendarChoices, PrivacyChoice } from "./calendar-choices"
import { ClientSettings, type GoogleClient } from "./client-settings"
import { ConnectionCard } from "./connection-card"
import { OperatorAccountSection } from "./operator-account"
import { TodoRules, type BoardOption } from "./todo-rules"
import { TurnOff } from "./turn-off"
import { useGoogleCalendar } from "./use-google-calendar"

interface Props {
  /** The instance's OAuth client and how to save it: the operator's alone. A member's page names neither. */
  client?: GoogleClient
  onSaveClient?: (next: GoogleClient) => void
  /** Changes when the gateway config has been written, so what depends on it is read again. */
  savedKey: unknown
  /** The planning settings, shown once the calendar is on. */
  children?: React.ReactNode
  /** The boards new Todos may go to, when the caller has its own list of them (a member's boards). */
  boards?: BoardOption[]
}

const Note = ({ children }: { children: React.ReactNode }) => (
  <p className="mb-[var(--space-4)] text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]" role="alert">
    {children}
  </p>
)

/** Settings → Calendar: the Google connection and what it reads and writes. */
export function CalendarSettingsSection({ client, onSaveClient, savedKey, boards, children }: Props) {
  const { data, loadError, actionError, busy, reload, run, awaitSync } = useGoogleCalendar(savedKey)
  const actions = { busy, run, awaitSync }

  if (!data) {
    if (!loadError) {
      return (
        <p className="flex items-center gap-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
          <Loader2 size={16} className="animate-spin" aria-hidden /> Loading calendar settings…
        </p>
      )
    }
    return (
      <>
        <Note>Calendar settings could not be read: {loadError}</Note>
        <Button variant="secondary" onClick={() => void reload()}>Try again</Button>
      </>
    )
  }
  const { settings, status } = data
  const canSetUpClient = client !== undefined && onSaveClient !== undefined
  return (
    <>
      {actionError && <Note>{actionError}</Note>}
      <Section title="Your calendar">
        <FieldBlock>
          <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            {settings.enabled ? "Your calendar is on." : "Your calendar is off: nothing is planned on it and Google is not synced."}
          </p>
          <div>
            {settings.enabled ? <TurnOff actions={actions} /> : <Button disabled={busy} onClick={() => void run(enableCalendar)}>Turn calendar on</Button>}
          </div>
        </FieldBlock>
      </Section>
      <OperatorAccountSection asked={client !== undefined} />
      <ConnectionCard status={status} actions={actions} canSetUpClient={canSetUpClient} />
      {status.connected && (
        <>
          <CalendarChoices status={status} actions={actions} />
          <PrivacyChoice status={status} actions={actions} />
          <TodoRules status={status} actions={actions} boards={boards} />
        </>
      )}
      {settings.enabled && children}
      {canSetUpClient && <ClientSettings key={client.clientId ?? ""} client={client} onSave={onSaveClient} />}
    </>
  )
}
