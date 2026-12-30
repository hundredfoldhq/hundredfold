import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { RefreshCw } from "@/components/ui/icon"
import { api, type EngineLogin, type LoginRetry, type StoppedSession } from "@/lib/api"
import { agoLabel } from "./format"
import { InlineMessage } from "@/components/ui/inline-message"

/** Sessions named before the rest are behind "Show all". */
const NAMED = 4

const count = (n: number): string => `${n} ${n === 1 ? "session" : "sessions"}`
const quoted = (session: StoppedSession | undefined): string => (session ? `“${session.title}”` : "a session")

const running = (retry: LoginRetry | undefined): retry is LoginRetry => retry !== undefined && retry.phase !== "done"

/** What a run under way is doing. */
function progressText(retry: LoginRetry, waiting: number): string {
  if (retry.phase === "reading") return "Checking the login…"
  if (retry.phase === "proving") return `Trying ${quoted(retry.proof)} first. The rest follow once the provider answers it.`
  const done = retry.restarted.length
  return `The login works. Restarted ${done} of ${done + waiting}, a few seconds apart…`
}

/** How a run ended: what was restarted, and what to do about the rest. */
function outcomeText(retry: LoginRetry, waiting: number, renew: string | undefined): string {
  if (retry.outcome === "signed-out") return `Still signed out, so nothing was restarted.${renew ? ` To sign in, ${renew}.` : ""}`
  return restartText(retry, waiting > 0 ? ` ${count(waiting)} still waiting.` : "")
}

function unprovenText(retry: LoginRetry): string {
  if (retry.proof) return `${quoted(retry.proof)} has not shown that the login works; open it to see why.`
  return retry.hidden ? "The session that was tried has not shown that the login works." : "Nothing could be restarted."
}

/** The same for a login that was not read as signed out. `rest`: how many sessions still wait. */
function restartText(retry: LoginRetry, rest: string): string {
  switch (retry.outcome) {
    case "restarted":
      return retry.hidden && retry.restarted.length === 0 ? "The login works." : `Restarted ${count(retry.restarted.length)}.`
    case "refused":
      return `The provider refused this login again when ${quoted(retry.proof)} was restarted.${rest} Sign in, then try again.`
    case "unreachable":
      return `The host or the provider could not be reached when ${quoted(retry.proof)} was restarted.${rest} Try again once it is back.`
    case "unproven":
      return `${unprovenText(retry)}${rest}`
    case "signed-in":
      return "Signed in. No stopped sessions to restart."
    case "unreadable":
      return "This login cannot be checked from here, and no stopped session is waiting to test it. The next session on it will show whether it works."
    default:
      return `The retry stopped part-way after restarting ${count(retry.restarted.length)}.${rest} Try again.`
  }
}

const isDown = (login: EngineLogin): boolean => login.state === "expired" || login.state === "refused"

/** Whether signing in has something to bring back, or has yet to be done. */
const needsRetry = (login: EngineLogin): boolean => isDown(login) || (login.stopped ?? []).length > 0 || login.stoppedHidden === true

/** A finished run is old news once the login has stopped something after it. */
function currentReport(login: EngineLogin): LoginRetry | undefined {
  const { retry, stopped = [] } = login
  return retry?.finishedAt && stopped.some((session) => session.stoppedAt > retry.finishedAt!) ? undefined : retry
}

function SessionLink({ session }: { session: StoppedSession }) {
  return (
    <Link
      to={`/chat/${session.id}`}
      className="focus-outline rounded-[var(--radius-sm)] font-[var(--weight-medium)] text-[var(--accent-soft-foreground)] outline-none [overflow-wrap:anywhere] hover:underline"
    >
      {session.title}
    </Link>
  )
}

function StoppedList({ sessions, now }: { sessions: StoppedSession[]; now: number }) {
  const [all, setAll] = useState(false)
  const shown = all ? sessions : sessions.slice(0, NAMED)
  return (
    <div className="pb-[var(--space-3)]" data-testid="login-stopped">
      <div className="font-[var(--weight-semibold)] text-[var(--text-primary)]">This sign-out stopped {count(sessions.length)}</div>
      <ul className="mt-[var(--space-1)] space-y-[var(--space-1)]">
        {shown.map((session) => (
          <li key={session.id}>
            <SessionLink session={session} />
            <span className="text-[var(--text-tertiary)]">{session.employee ? ` · ${session.employee}` : ""} · {agoLabel(session.stoppedAt, now)}</span>
          </li>
        ))}
      </ul>
      {sessions.length > shown.length ? (
        <Button variant="link" size="xs" className="mt-[var(--space-1)] px-0" onClick={() => setAll(true)}>Show all {sessions.length}</Button>
      ) : null}
    </div>
  )
}

/** That a login stopped sessions this reader may not open, which are not named. */
function HiddenStops({ login }: { login: EngineLogin }) {
  if (!login.stoppedHidden) return null
  return (
    <p className="pb-[var(--space-3)]">
      This sign-out {login.stopped?.length ? "also " : ""}stopped sessions on private boards you are not on. Trying again restarts them too.
    </p>
  )
}

function Report({ retry, waiting, renew }: { retry: LoginRetry; waiting: number; renew: string | undefined }) {
  return (
    <div className="pt-[var(--space-3)]" data-testid="login-retry-report">
      <p className="text-[var(--text-primary)] [overflow-wrap:anywhere]">{running(retry) ? progressText(retry, waiting) : outcomeText(retry, waiting, renew)}</p>
      {retry.hidden ? <p>It also tried sessions on private boards you are not on, which are not listed here.</p> : null}
      {retry.skipped.length > 0 ? (
        <ul className="mt-[var(--space-1)] space-y-[var(--space-1)]" aria-label="Not restarted">
          {retry.skipped.map((session) => <li key={session.id}>Not restarted: <SessionLink session={session} />, {session.reason}.</li>)}
        </ul>
      ) : null}
    </div>
  )
}

/** Ask for the retry once; pending until the page has read a run newer than the press, so the button cannot be pressed twice in between. */
function useRetry(login: EngineLogin, onRetry: () => void) {
  const [pressed, setPressed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const startedAt = login.retry?.startedAt
  useEffect(() => setPressed(false), [startedAt])
  const press = () => {
    setPressed(true)
    setError(null)
    api.retryLogin(login.key).then(onRetry, (err: unknown) => {
      setPressed(false)
      setError(err instanceof Error ? err.message : "The request failed.")
    })
  }
  return { busy: pressed || running(login.retry), error, press }
}

function RetryButton({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  return (
    <Button variant="secondary" size="sm" onClick={onPress} disabled={busy} aria-busy={busy}>
      <RefreshCw aria-hidden className={busy ? "animate-spin" : ""} />
      I’ve logged in, try again
    </Button>
  )
}

/**
 * What a signed-out login stopped, and the press that follows signing in: the gateway reads the login again and
 * restarts those sessions. Shown on a login that is down, has stopped sessions, or has just been retried.
 */
export function LoginRetryPanel({ login, renewShown, now, onRetry }: { login: EngineLogin; renewShown: boolean; now: number; onRetry: () => void }) {
  const { busy, error, press } = useRetry(login, onRetry)
  const stopped = login.stopped ?? []
  const needed = needsRetry(login)
  const report = currentReport(login)
  if (!needed && !report) return null
  return (
    <div className="col-span-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)] sm:col-span-4" data-testid="login-retry">
      {stopped.length > 0 ? <StoppedList sessions={stopped} now={now} /> : null}
      <HiddenStops login={login} />
      {needed ? <RetryButton busy={busy} onPress={press} /> : null}
      <div role="status">{report ? <Report retry={report} waiting={stopped.length} renew={renewShown ? undefined : login.renew} /> : null}</div>
      {error ? <InlineMessage level="error" className="pt-[var(--space-3)]">Could not start the retry: {error}</InlineMessage> : null}
    </div>
  )
}
