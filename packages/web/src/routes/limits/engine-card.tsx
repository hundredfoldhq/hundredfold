import { Fragment } from "react"
import { AlertTriangle } from "@/components/ui/icon"
import { AccountBoostControl } from "@/components/account-boost"
import { DatedResetsControl } from "@/components/account-dated-resets"
import { WeeklyResetControl } from "@/components/account-weekly-reset"
import { Skeleton } from "@/components/ui/skeleton"
import type { EngineLimitAccountSnapshot, EngineLimitEngineSnapshot, EngineLimitWindow } from "@/lib/api"
import { engineDisplayName } from "@/lib/engine-names"
import { accountStatus } from "./account-status"
import { AccountFacts, isOpencodeAccount } from "./opencode-account-parts"
import { OpencodeUsageBody } from "./provider-usage"
import { agoLabel, barColor, clampPercent, resetLabel, windowLabel } from "./format"
import { deriveFreshness, type FreshnessKind } from "./use-engine-limits"

// Freshness kind → badge tone + label, evaluated at render time so a snapshot
// that ages past the freshness window flips to "Stale" without a re-fetch and a
// long-open tab can never present hours-old data as current.
function badge(kind: FreshnessKind, engine: EngineLimitEngineSnapshot, now: number) {
  switch (kind) {
    case "pending":
      return { color: "var(--text-tertiary)", label: "Loading" }
    case "outdated":
      return { color: "var(--system-orange)", label: engine.refreshedAt ? `Out of date · ${agoLabel(engine.refreshedAt, now)}` : "Out of date" }
    case "live":
      return { color: "var(--system-green)", label: "Live" }
    case "fresh":
      return { color: "var(--text-tertiary)", label: `Updated ${agoLabel(engine.refreshedAt, now)}` }
    case "stale":
      return { color: "var(--system-orange)", label: `Stale · ${agoLabel(engine.refreshedAt, now)}` }
    case "error":
      return { color: "var(--system-red)", label: "Error" }
    case "unavailable":
      return { color: "var(--text-tertiary)", label: "Unavailable" }
    case "unsupported":
      return { color: "var(--text-tertiary)", label: "Not metered" }
    default:
      return { color: "var(--text-tertiary)", label: "No data" }
  }
}

// Fixed, operator-safe note per freshness kind. Deliberately does NOT render
// `engine.error` verbatim: that field can carry raw parser/exception text, so
// the client shows only allowlisted copy. `unsupportedReason` is collector-
// authored literal copy (never exception-derived) and is safe to surface.
function noteFor(engine: EngineLimitEngineSnapshot, kind: FreshnessKind): string | null {
  switch (kind) {
    case "pending":
    case "outdated":
      return engine.outOfDate ?? null
    case "stale":
      return engine.error
        ? "Couldn’t refresh — showing last-known values."
        : "Last-known snapshot is over 30 minutes old — may be out of date."
    case "error":
      return "Latest limits couldn’t be read."
    case "unavailable":
    case "unsupported":
      return engine.unsupportedReason ?? null
    default:
      return null
  }
}

/** A break opportunity at each dot of a dotted config key, so a long one wraps between its parts. */
function breakableAtDots(text: string) {
  return text.split(/(?<=\w\.)(?=\w{4})/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)
}

function WindowBar({ window, now }: { window: EngineLimitWindow; now: number }) {
  const observed = window.usedPercent !== undefined
  const used = clampPercent(window.usedPercent)
  const reset = resetLabel(window.resetsAtIso, now)

  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-[var(--space-3)]">
        <span className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          {windowLabel(window)} window
        </span>
        <span className="text-[length:var(--text-body)] font-[var(--weight-bold)] text-[var(--text-primary)] tabular-nums">
          {observed ? `${window.usedPercent}%` : "—"}
        </span>
      </div>
      <div className="mt-[var(--space-2)] h-2 rounded-full bg-surface overflow-hidden">
        {observed && (
          <div
            className="h-full rounded-full transition-[width] duration-500 ease-[var(--ease-smooth)]"
            style={{ width: `${used}%`, background: barColor(window.usedPercent) }}
          />
        )}
      </div>
      {reset && (
        <div className="mt-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{reset}</div>
      )}
    </div>
  )
}

interface Tone {
  color: string
  label: string
}

function creditLabelFor(engine: EngineLimitEngineSnapshot): string | null {
  const credits = engine.credits
  if (credits?.unlimited) return "Unlimited credits"
  return credits?.balance ? `Credits ${credits.balance}` : null
}

/** An account's own flags take over the badge and the note; otherwise the engine's freshness does. */
function toneAndNote(engine: EngineLimitEngineSnapshot, account: EngineLimitAccountSnapshot | undefined, now: number): { tone: Tone; note: string | null } {
  const status = account ? accountStatus(account, now) : null
  if (status) return { tone: status, note: status.note }
  // The panel on the card says why; the engine's "not metered" copy would contradict a reading that failed.
  if (!engine.pending && engine.providerUsage?.status === "unavailable") return { tone: { color: "var(--system-orange)", label: "Usage unavailable" }, note: null }
  const kind = deriveFreshness(engine, now).kind
  return { tone: badge(kind, engine, now), note: noteFor(engine, kind) }
}

function CardHeader({ engine, account, title, tone }: {
  engine: EngineLimitEngineSnapshot
  account?: EngineLimitAccountSnapshot
  title?: string
  tone: Tone
}) {
  const where = account?.location
  const remoteHost = where?.kind === "remote" ? where.host : null
  // An account's own label (".claude-friend", "harry@studio") is shown as written;
  // an engine's name goes through the shared display-name helper ("Muse Code",
  // "opencode") rather than a CSS `capitalize`, which mangles both.
  const label = title ?? engine.name
  const isEngineName = !title || title === engine.name
  return (
    <div className="flex items-start justify-between gap-[var(--space-3)]">
      <div className="min-w-0">
        {/* With no group headings left, a profile card names its engine above the
            profile so an account never reads as an engine of its own. */}
        {!isEngineName && (
          <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] truncate">
            {engineDisplayName(engine.name)}
          </div>
        )}
        <div className="flex items-baseline gap-[var(--space-3)] min-w-0">
          <h2 className="text-[length:var(--text-body)] font-[var(--weight-semibold)] text-[var(--text-primary)] truncate">
            {isEngineName ? engineDisplayName(label) : label}
          </h2>
          {engine.accountPlan && (
            <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] truncate">
              {engine.accountPlan}
            </span>
          )}
        </div>
        {remoteHost && (
          <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] truncate">on {remoteHost}</div>
        )}
      </div>
      {/* The dot repeats the words beside it, so it stays out of the accessible text. */}
      <span className="flex items-center gap-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-secondary)] whitespace-nowrap">
        <span aria-hidden className="w-2 h-2 rounded-full" style={{ background: tone.color }} />
        {tone.label}
      </span>
    </div>
  )
}

function Windows({ engine, now }: { engine: EngineLimitEngineSnapshot; now: number }) {
  const windows = engine.windows || []
  if (windows.length === 0) {
    return (
      <div className="mt-[var(--space-6)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        No quota windows observed yet.
      </div>
    )
  }
  return (
    <div className="mt-[var(--space-6)] grid gap-[var(--space-5)]">
      {windows.map((window) => (
        <WindowBar key={`${engine.name}-${window.name}`} window={window} now={now} />
      ))}
    </div>
  )
}

/** A card whose first reading is still being taken. */
function PendingBody() {
  return (
    <div className="mt-[var(--space-6)] grid gap-[var(--space-5)]" role="status" aria-label="Reading limits" data-testid="card-pending">
      <Skeleton height={36} />
      <Skeleton height={36} />
    </div>
  )
}

function hasBucketWindows(engine: EngineLimitEngineSnapshot): boolean {
  return engine.buckets?.some((b) => (b.windows?.length ?? 0) + (b.primary ? 1 : 0) > 0) ?? false
}

/** An opencode account's figures and facts, an opencode engine's own buckets or provider reading, or any other engine's windows. */
function CardBody({ engine, account, now }: { engine: EngineLimitEngineSnapshot; account?: EngineLimitAccountSnapshot; now: number }) {
  if (engine.pending) return <PendingBody />
  if (isOpencodeAccount(account)) {
    return (
      <>
        <OpencodeUsageBody usage={account.providerUsage} buckets={account.buckets} provider={account.provider} covered={account.providerUsage?.provider ?? account.provider} now={now} />
        <AccountFacts account={account} now={now} />
      </>
    )
  }
  if (engine.name === "opencode" && (engine.providerUsage || hasBucketWindows(engine))) {
    return <OpencodeUsageBody usage={engine.providerUsage} buckets={engine.buckets} covered={engine.providerUsage?.provider} now={now} />
  }
  return <Windows engine={engine} now={now} />
}

/** One configured agent: an engine, or an account (engine + profile) when the
 *  engine reports several. `account` carries the per-account state and `title`
 *  its name. */
export interface EngineCardProps {
  engine: EngineLimitEngineSnapshot
  now: number
  account?: EngineLimitAccountSnapshot
  title?: string
}

/** The account key a boost names for this card: a Claude card's account, or the default login's when it reports no accounts.
 *  Only Claude's: another engine's account key is a name of its own choosing, which may spell `claude`. */
function boostKeyOf(engine: EngineLimitEngineSnapshot, account?: EngineLimitAccountSnapshot): string | undefined {
  if (engine.pending || engine.name !== "claude") return undefined
  return account?.account ?? "claude"
}

/** The switch for the weekly limit reset, on a Claude card the gateway says can have one. */
function WeeklyReset({ account, reading, title }: { account: string | undefined; reading: EngineLimitEngineSnapshot; title?: string }) {
  if (!account || !reading.weeklyReset) return null
  return <div className="mt-[var(--space-5)]"><WeeklyResetControl account={account} label={title ?? "claude"} reading={reading.weeklyReset} /></div>
}

/** The account's one-off resets, on a Claude card the gateway says can hold them. */
function DatedResets({ account, reading, title }: { account: string | undefined; reading: EngineLimitEngineSnapshot; title?: string }) {
  if (!account || !reading.datedResets) return null
  return <div className="mt-[var(--space-5)]"><DatedResetsControl account={account} label={title ?? "claude"} reading={reading.datedResets} /></div>
}

export function EngineCard({ engine, now, account, title }: EngineCardProps) {
  const { tone, note } = toneAndNote(engine, account, now)
  const boostKey = boostKeyOf(engine, account)
  const creditLabel = creditLabelFor(engine)

  return (
    // A well on the tab's panel (the mock-ups' limit card): surface-secondary, no
    // border or shadow. `h-full` in an even-row grid gives every card the same
    // height whatever it has to say. Its notes name config keys and env vars
    // longer than a card is wide, so anything that wraps may break inside one.
    <article className="flex h-full flex-col rounded-[var(--radius-xl)] bg-surface-secondary p-[var(--space-5)] [overflow-wrap:anywhere]" data-testid="engine-card">
      <CardHeader engine={engine} account={account} title={title} tone={tone} />

      {account && account.employees.length > 0 && (
        <div className="mt-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          Used by {account.employees.join(", ")}
        </div>
      )}

      <div className="flex-1">
        <CardBody engine={engine} account={account} now={now} />
      </div>

      {boostKey && <div className="mt-[var(--space-5)]"><AccountBoostControl accountKey={boostKey} compact /></div>}
      <WeeklyReset account={boostKey} reading={account ?? engine} title={title} />
      <DatedResets account={boostKey} reading={account ?? engine} title={title} />

      {creditLabel && (
        <div className="mt-[var(--space-5)] text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          {creditLabel}
        </div>
      )}

      {note && (
        <div className="mt-[var(--space-5)] flex items-start gap-[var(--space-2)] border-t border-[var(--separator)] pt-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          <span className="flex h-[1lh] flex-none items-center"><AlertTriangle size={14} aria-hidden style={{ color: tone.color }} /></span>
          <span>{breakableAtDots(note)}</span>
        </div>
      )}
    </article>
  )
}
