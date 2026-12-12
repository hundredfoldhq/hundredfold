import type { EngineLogin, EngineLoginState } from "@/lib/api"
import { engineDisplayName } from "@/lib/engine-names"
import { agoLabel, expiryLabel } from "./format"

const STATE: Record<EngineLoginState, { label: string; color: string }> = {
  ok: { label: "OK", color: "var(--system-green)" },
  expiring: { label: "Expiring soon", color: "var(--system-orange)" },
  expired: { label: "Expired", color: "var(--system-red)" },
  refused: { label: "Refused", color: "var(--system-red)" },
  unknown: { label: "Unknown", color: "var(--text-quaternary)" },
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

function LoginRow({ login, now }: { login: EngineLogin; now: number }) {
  const state = STATE[login.state]
  return (
    <li
      className="grid gap-x-[var(--space-5)] gap-y-[var(--space-2)] py-[var(--space-4)] sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1fr)] sm:items-start"
      data-testid="login-row"
      data-login-key={login.key}
      data-state={login.state}
    >
      <div className="min-w-0">
        <div className="truncate text-[length:var(--text-body)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
          {engineDisplayName(login.engine)}
          {login.account !== login.engine && login.account !== "default" ? (
            <span className="font-[var(--weight-regular)] text-[var(--text-secondary)]"> · {login.account}</span>
          ) : null}
        </div>
        <div className="truncate text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          {login.host} · {login.location === "remote" ? "remote host" : "gateway host"} · {AUTH[login.auth]}
        </div>
      </div>
      <span className="flex items-center gap-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--text-primary)]" data-testid="login-state">
        <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ background: state.color }} />
        {state.label}
      </span>
      <span className="text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]" data-testid="login-expiry">
        {expiryText(login, now)}
      </span>
      <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">checked {agoLabel(login.checkedAt, now)}</span>
      <div className="text-[length:var(--text-footnote)] text-[var(--text-secondary)] sm:col-span-4">
        {login.detail}
        {needsAction(login.state) ? <span className="text-[var(--text-primary)]"> Renew: {login.renew}.</span> : null}
      </div>
    </li>
  )
}

/**
 * Every configured engine login with its state and, only where the engine states one, its expiry —
 * the gateway's own and each remote host's. Beneath the usage cards: usage is how much is left,
 * this is whether the login will still work.
 */
export function LoginsSection({ logins, now }: { logins: EngineLogin[] | undefined; now: number }) {
  if (!logins?.length) return null
  return (
    <section className="mt-[var(--space-8)]" aria-labelledby="logins-heading" data-testid="logins-section">
      <h2 id="logins-heading" className="text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
        Logins
      </h2>
      <p className="mt-[var(--space-1)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        Whether each engine&rsquo;s sign-in still works, read without running a turn. A date is shown only when the engine states one.
      </p>
      <ul className="glass-card mt-[var(--space-4)] divide-y divide-[var(--separator)] rounded-[var(--radius-xl)] px-[var(--space-6)]">
        {logins.map((login) => <LoginRow key={login.key} login={login} now={now} />)}
      </ul>
    </section>
  )
}
