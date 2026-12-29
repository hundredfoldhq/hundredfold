import { Badge } from "@/components/ui/badge"
import { AlertTriangle, CheckCircle, CircleAlert, Clock, Info, type IconComponent } from "@/components/ui/icon"
import type { EngineLogin, EngineLoginState } from "@/lib/api"
import { engineDisplayName } from "@/lib/engine-names"
import { agoLabel, expiryLabel } from "./format"
import { LoginRetryPanel } from "./login-retry-panel"
import { InlineMessage } from "@/components/ui/inline-message"

// Each state is a chip with an icon and its words, so none rests on colour alone.
const STATE: Record<EngineLoginState, { label: string; variant: "success" | "warning" | "destructive" | "secondary"; Icon: IconComponent }> = {
  ok: { label: "OK", variant: "success", Icon: CheckCircle },
  expiring: { label: "Expiring soon", variant: "warning", Icon: Clock },
  expired: { label: "Expired", variant: "destructive", Icon: CircleAlert },
  refused: { label: "Refused", variant: "destructive", Icon: AlertTriangle },
  unknown: { label: "Unknown", variant: "secondary", Icon: Info },
}

const AUTH: Record<EngineLogin["auth"], string> = {
  oauth: "OAuth sign-in",
  "api-key": "API key",
  env: "Environment token",
  unknown: "Not read",
}

/** The login's end, or — said plainly — that its engine states none. Never a guess. */
function expiryText(login: EngineLogin, now: number): string {
  if (login.expiresAt) return expiryLabel(login.expiresAt, now)
  return login.state === "unknown" ? "—" : "No expiry stated"
}

function needsAction(state: EngineLoginState): boolean {
  return state === "expiring" || state === "expired" || state === "refused"
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{label}</div>
      {children}
    </div>
  )
}

function LoginRow({ login, now, onRetry }: { login: EngineLogin; now: number; onRetry: () => void }) {
  const state = STATE[login.state]
  return (
    <li
      className="grid grid-cols-2 gap-x-[var(--space-5)] gap-y-[var(--space-3)] py-[var(--space-4)] first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1.5fr)_8.5rem_minmax(0,1.2fr)_minmax(0,0.8fr)] sm:items-start"
      data-testid="login-row"
      data-login-key={login.key}
      data-state={login.state}
    >
      <div className="col-span-2 min-w-0 sm:col-span-1">
        <div className="text-[length:var(--text-body)] font-[var(--weight-semibold)] text-[var(--text-primary)] [overflow-wrap:anywhere]">
          {engineDisplayName(login.engine)}
          {login.account !== login.engine && login.account !== "default" ? (
            <span className="font-[var(--weight-regular)] text-[var(--text-secondary)]"> · {login.account}</span>
          ) : null}
        </div>
        <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
          {login.host} · {login.location === "remote" ? "remote host" : "gateway host"} · {AUTH[login.auth]}
        </div>
      </div>
      <div className="col-span-2 sm:col-span-1 sm:justify-self-start">
        <Badge variant={state.variant} data-testid="login-state">
          <state.Icon size={12} aria-hidden />
          {state.label}
        </Badge>
      </div>
      <Fact label="Expiry">
        <div className="text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]" data-testid="login-expiry">
          {expiryText(login, now)}
        </div>
      </Fact>
      <Fact label="Last checked">
        <div className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{agoLabel(login.checkedAt, now)}</div>
      </Fact>
      <div className="col-span-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)] [overflow-wrap:anywhere] sm:col-span-4">
        {login.outOfDate ? <InlineMessage level="warning" as="span">{login.outOfDate} </InlineMessage> : null}
        {login.detail}
        {needsAction(login.state) ? <span className="font-[var(--weight-medium)] text-[var(--text-primary)]"> Renew: {login.renew}.</span> : null}
      </div>
      <LoginRetryPanel login={login} renewShown={needsAction(login.state)} now={now} onRetry={onRetry} />
    </li>
  )
}

/**
 * Every configured engine login with its state and, only where the engine states one, its expiry —
 * the gateway's own and each remote host's. Beneath the usage cards: usage is how much is left,
 * this is whether the login will still work.
 */
export function LoginsSection({ logins = [], pending = [], now, onRetry }: { logins: EngineLogin[] | undefined; pending?: string[]; now: number; onRetry: () => void }) {
  if (logins.length === 0 && pending.length === 0) return null
  return (
    <section className="mt-[var(--space-8)]" aria-labelledby="logins-heading" data-testid="logins-section">
      <h2 id="logins-heading" className="text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
        Logins
      </h2>
      <p className="mt-[var(--space-1)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        Whether each engine&rsquo;s sign-in still works, read without running a turn. A date is shown only when the engine states one. When a sign-out stops sessions, sign in again and restart them from here.
      </p>
      {/* A well on the tab's panel, like the usage cards above: surface-secondary, no border or shadow. */}
      <ul className="mt-[var(--space-4)] divide-y divide-[var(--separator)] rounded-[var(--radius-xl)] bg-surface-secondary p-[var(--space-5)]">
        {logins.map((login) => <LoginRow key={login.key} login={login} now={now} onRetry={onRetry} />)}
        {pending.map((host) => (
          <li key={`pending-${host}`} role="status" data-testid="login-pending" className="py-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
            Reading the logins on {host}…
          </li>
        ))}
      </ul>
    </section>
  )
}
