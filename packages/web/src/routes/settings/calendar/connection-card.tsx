import { AlertTriangle, Calendar, Clock } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { syncGoogle, type GoogleStatusWire } from "@/lib/google-calendar-api"
import { FieldBlock, Section } from "../shared"
import { ConnectSteps } from "./connect-steps"
import { Disconnect } from "./disconnect-dialog"
import type { GoogleCalendarActions } from "./use-google-calendar"

/** Each state in words as well as colour. */
const STATES = {
  ok: { label: "Connected", variant: "success" },
  error: { label: "Sync failing", variant: "destructive" },
  auth_expired: { label: "Reconnect needed", variant: "destructive" },
} as const

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

function Problem({ status }: { status: GoogleStatusWire }) {
  if (!status.lastError) return null
  return (
    <FieldBlock>
      <div role="alert" className="flex gap-[var(--space-2)] rounded-[var(--radius-md)] bg-danger-soft p-[var(--space-3)] text-[var(--danger-soft-foreground)]">
        <AlertTriangle size={16} className="mt-px shrink-0" aria-hidden />
        <p className="min-w-0 break-words text-[length:var(--text-footnote)]">{status.lastError}</p>
      </div>
    </FieldBlock>
  )
}

function Connected({ status, actions }: { status: GoogleStatusWire; actions: GoogleCalendarActions }) {
  const state = STATES[status.status ?? "ok"]
  const sync = async () => {
    if (await actions.run(syncGoogle)) actions.awaitSync(status)
  }
  return (
    <>
      <FieldBlock>
        <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
          <span className="flex min-w-0 items-center gap-[var(--space-2)]">
            <Calendar size={18} className="shrink-0" aria-hidden />
            <span className="min-w-0 break-all text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">
              {status.account}
            </span>
          </span>
          <Badge variant={state.variant}>{state.label}</Badge>
        </div>
        <p className="flex items-center gap-[var(--space-1)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          <Clock size={12} aria-hidden />
          {status.lastSyncAt ? `Last synced ${when(status.lastSyncAt)}` : "Not synced yet"}
        </p>
      </FieldBlock>
      <Problem status={status} />
      {status.status === "auth_expired" && (
        <FieldBlock>
          <ConnectSteps label="Reconnect Google" actions={actions} />
        </FieldBlock>
      )}
      <FieldBlock className="flex-row flex-wrap items-center justify-between">
        <Button variant="secondary" disabled={actions.busy || status.status === "auth_expired"} onClick={() => void sync()}>
          Sync now
        </Button>
        <Disconnect actions={actions} />
      </FieldBlock>
    </>
  )
}

/** Why Google cannot be connected yet. Whoever sets the client up is told to; anyone else, who it is that must. */
const NO_CLIENT = {
  operator: "Save a Google OAuth client below first.",
  member: "The operator of this instance needs to set up Google first. It is done once, for everyone, and then you can connect your own account here.",
}

function NotConnected({ status, actions, canSetUpClient }: { status: GoogleStatusWire; actions: GoogleCalendarActions; canSetUpClient: boolean }) {
  return (
    <FieldBlock>
      <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        {status.clientConfigured
          ? "Your meetings then keep work out of their time, and your work blocks show in a calendar of their own."
          : NO_CLIENT[canSetUpClient ? "operator" : "member"]}
      </p>
      {status.clientConfigured && <ConnectSteps label="Connect Google" actions={actions} />}
    </FieldBlock>
  )
}

export function ConnectionCard({ status, actions, canSetUpClient = true }: {
  status: GoogleStatusWire
  actions: GoogleCalendarActions
  /** True where the page also holds the OAuth client's own settings: the operator's. */
  canSetUpClient?: boolean
}) {
  return (
    <Section title="Google Calendar">
      {status.connected
        ? <Connected status={status} actions={actions} />
        : <NotConnected status={status} actions={actions} canSetUpClient={canSetUpClient} />}
    </Section>
  )
}
