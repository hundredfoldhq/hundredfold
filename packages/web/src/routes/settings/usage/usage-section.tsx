import { Link } from "react-router-dom"
import { ApiError } from "@/lib/api"
import type { UsageAnalytics } from "@hundredfold/usage-analytics-wire"
import { AlertTriangle, Info } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { ActivityGroup } from "./activity-charts"
import type { Frame } from "./chart-frame"
import { UsageFilters } from "./filters"
import { formatCount, formatExact, formatInstantDay, instantLocalDay } from "./format"
import { useUsageNames } from "./names"
import { StatTiles } from "./stat-tiles"
import { TokensGroup } from "./token-charts"
import { useUsageAnalytics } from "./use-usage-analytics"
import { useUsageView } from "./use-usage-view"
import { TOKEN_KINDS, type TokenKind } from "./usage-view"

function plural(count: number, one: string, many: string) {
  return `${formatExact(count)} ${count === 1 ? one : many}`
}

/** What the figures leave out: days before tokens were recorded, and turns whose engine gave no count. */
function noticesOf(data: UsageAnalytics, timeZone: string): string[] {
  const notes: string[] = []
  const since = data.tokensSince === null ? null : instantLocalDay(data.tokensSince, timeZone)
  if (data.tokensSince === null && data.totals.turns > 0) notes.push("No token counts have been recorded yet, and the cost of turns from before they were may be incomplete.")
  if (data.tokensSince !== null && since !== null && data.range.from < since) notes.push(`Tokens recorded since ${formatInstantDay(data.tokensSince, timeZone)}. Earlier days in this range show none, and their cost may be incomplete.`)
  const missing = data.totals.turnsWithoutTokens
  if (missing > 0) {
    notes.push(`${plural(missing, "turn", "turns")} reported no token count, so ${missing === 1 ? "it is" : "they are"} missing from the token figures (of ${formatExact(data.totals.turns)} in all).`)
  }
  return notes
}

function Notices({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null
  return (
    <ul data-testid="usage-notices" className="flex flex-col gap-1.5">
      {notes.map((note) => (
        <li key={note} className="flex items-start gap-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          <Info size={14} aria-hidden className="mt-0.5 shrink-0" />
          {note}
        </li>
      ))}
    </ul>
  )
}

function ErrorPanel({ message, onRetry, retrying }: { message: string; onRetry: (() => void) | null; retrying: boolean }) {
  return (
    <div
      role="alert"
      data-testid="usage-error"
      className="flex flex-wrap items-center justify-between gap-[var(--space-3)] rounded-[var(--radius-lg)] bg-danger-soft px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]"
    >
      <span className="flex min-w-0 items-start gap-2">
        <AlertTriangle size={16} aria-hidden className="mt-0.5 shrink-0" />
        <span className="min-w-0 break-words">{message}</span>
      </span>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
          Try again
        </Button>
      ) : null}
    </div>
  )
}

function Heading({ progress }: { progress: string | null }) {
  return (
    <div className="px-[var(--space-3)] @min-[640px]/settings:px-[var(--space-5)]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-[var(--space-4)] gap-y-1">
        <h2 id="usage-heading" className="text-[length:var(--text-title2)] font-[var(--weight-bold)] text-[var(--text-primary)]">
          Token analytics
        </h2>
        <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          What agents used, not what is left of an allowance. For that, see <Link to="/limits" className="text-[var(--accent-soft-foreground)] underline underline-offset-2">Limits</Link>.
        </p>
      </div>
      {progress ? (
        <p role="status" data-testid="usage-updating" className="mt-1 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          {progress}
        </p>
      ) : null}
    </div>
  )
}

/** The analytics are the operator's (like the cost report): a refusal will not change by asking again. */
const isRefusal = (error: unknown) => error instanceof ApiError && (error.status === 403 || error.status === 401)

function failureMessage(rangeTooLong: boolean, error: unknown): string {
  if (rangeTooLong) return "That date range is too long to chart."
  if (isRefusal(error)) return "Token analytics is for the operator of this gateway, and this sign-in cannot read it."
  const reason = error instanceof Error && error.message ? error.message : "The gateway did not answer"
  return `Couldn\u2019t load token analytics: ${reason.replace(/\.$/, "")}.`
}

type Query = ReturnType<typeof useUsageAnalytics>

/** How the one request stands, for every card. `asked` is whether the view made a request at all. */
function frameOf(query: Query, asked: boolean, bucket: Frame["bucket"]): Frame {
  const { data } = query
  // An answer that could not be refreshed is still this request's answer: only having none fails the cards.
  const failed = !asked || (query.isError && !data)
  // `isPlaceholderData`: another request's answer, whether this one's is on its way or waiting for a connection.
  return { data, failed, loading: !data && !failed, stale: query.isPlaceholderData, bucket: data?.range.bucket ?? bucket }
}

/** What is being waited for, in words, while the figures are not this request's. */
function progressOf(query: Query, { stale, loading }: Frame): string | null {
  if (query.isPaused && (stale || loading)) return "Waiting for a connection\u2026"
  return stale ? "Updating\u2026" : null
}

/** The screen's one request, and how it stands, as the frame every card is drawn from. */
function useScreen() {
  const state = useUsageView()
  const query = useUsageAnalytics(state.request?.query ?? null)
  const frame = frameOf(query, state.request !== null, state.request?.bucket ?? state.view.bucket)
  return { ...state, query, frame, progress: progressOf(query, frame) }
}

function Failure({ screen }: { screen: ReturnType<typeof useScreen> }) {
  const { query, request } = screen
  if (!screen.frame.failed && !query.isError) return null
  const retry = request === null || isRefusal(query.error) ? null : () => void query.refetch()
  const held = screen.frame.failed ? "" : " The figures below are from before."
  return <ErrorPanel message={failureMessage(request === null, query.error) + held} onRetry={retry} retrying={query.isFetching} />
}

/**
 * Settings > Token analytics: what agents used, by day, engine, model, employee, department and source. One request
 * answers the whole screen, so every tile and chart is drawn from the same answer and they cannot disagree.
 */
export function UsageSection() {
  const screen = useScreen()
  const { view, update, request, today, timeZone, frame } = screen
  const nameOf = useUsageNames()
  const toggleKind = (kind: TokenKind) =>
    update((current) => ({ ...current, hide: TOKEN_KINDS.filter((entry) => (entry === kind ? !current.hide.includes(kind) : current.hide.includes(entry))) }))
  return (
    <section data-testid="usage-section" aria-labelledby="usage-heading" className="@container/usage flex flex-col gap-[var(--space-5)] pb-[var(--space-8)] pt-[var(--space-5)]">
      <Heading progress={screen.progress} />
      <div className="flex flex-col gap-[var(--space-5)] px-[var(--space-3)] @min-[640px]/settings:px-[var(--space-5)]">
        <UsageFilters view={view} update={update} today={today} request={request} options={frame.data?.options} nameOf={nameOf} />
        <Failure screen={screen} />
        {frame.data ? <Notices notes={noticesOf(frame.data, timeZone)} /> : null}
        <StatTiles totals={frame.data?.totals} loading={frame.loading} stale={frame.stale} />
        <TokensGroup frame={frame} hide={view.hide} onToggle={toggleKind} nameOf={nameOf} />
        <ActivityGroup frame={frame} />
        <Announce frame={frame} />
      </div>
    </section>
  )
}

function Announce({ frame }: { frame: Frame }) {
  const { data, stale } = frame
  const text = data && !stale ? `Showing ${formatCount(data.totals.tokens.total)} tokens from ${data.range.from} to ${data.range.to}.` : ""
  return <span className="sr-only" aria-live="polite">{text}</span>
}
