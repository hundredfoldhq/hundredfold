import type { EngineLimitAccountSnapshot, EngineLimitBucket, EngineLimitEngineSnapshot, EngineLimitsResponse } from "@/lib/api"
import { EngineCard } from "./engine-card"

interface CardItem {
  key: string
  engine: EngineLimitEngineSnapshot
  account?: EngineLimitAccountSnapshot
  title?: string
}

/** The provider's reading of a provider no account covers. */
function hasUncoveredReading(engine: EngineLimitEngineSnapshot, covered: Set<string>): boolean {
  const provider = engine.providerUsage?.provider
  return engine.providerUsage !== undefined && (provider === undefined || !covered.has(provider))
}

/** The gateway's copy for a read that is only slow ("Still reading: the engine is slow to answer."): it resolves by itself. */
const SLOW_READ_PREFIX = "Still reading"

/** The engine's own read failing: an error, a snapshot gone stale, or a read that failed or found nothing (any out-of-date
 *  note but a merely slow read's). The accounts' cards are built from the ledger and the providers' readings, so they can
 *  look healthy while this is not, and the engine's card is where it is said. */
function hasOwnFault(engine: EngineLimitEngineSnapshot): boolean {
  const lapsed = Boolean(engine.outOfDate) && !engine.outOfDate!.startsWith(SLOW_READ_PREFIX)
  return engine.status === "error" || Boolean(engine.error) || engine.stale === true || lapsed
}

/** Whether the engine itself says anything of its own once the accounts' providers are taken out: a first reading
 *  still being taken, a fault of its own, a window of its own, credits, or the provider's reading of a provider no account covers.
 *  A read that is only slow ("Still reading: the engine is slow to answer.") says nothing the accounts' cards do not. */
function hasOwnReading(engine: EngineLimitEngineSnapshot, covered: Set<string>): boolean {
  if (engine.pending || hasOwnFault(engine) || (engine.windows?.length ?? 0) > 0) return true
  return engine.credits?.unlimited === true || Boolean(engine.credits?.balance) || hasUncoveredReading(engine, covered)
}

const hasWindows = (bucket: EngineLimitBucket): boolean => (bucket.windows?.length ?? 0) + (bucket.primary ? 1 : 0) > 0

/** Whether the engine's default-model plan names a provider an account covers. */
function planIsCovered({ accountPlan }: EngineLimitEngineSnapshot, covered: Set<string>): boolean {
  const planModel = accountPlan?.split(" · ")[0]
  return planModel !== undefined && covered.has(planModel.split("/")[0] ?? "")
}

/** The engine's own card when accounts exist: buckets of providers an account covers belong to that account's card,
 *  so only the rest (an `openrouter/*` bucket, say) stay here. Null when nothing is left: a card that only says
 *  "No quota windows observed yet." beside the accounts' cards is not worth its place. */
function uncoveredEngine(engine: EngineLimitEngineSnapshot, accounts: EngineLimitAccountSnapshot[]): EngineLimitEngineSnapshot | null {
  const covered = new Set(accounts.flatMap((a) => (a.provider === undefined ? [] : [a.provider])))
  if (!engine.buckets?.length) return hasOwnReading(engine, covered) ? engine : null
  // An uncovered bucket with no window has nothing to draw: it keeps the card only as far as the engine has something else to say.
  const buckets = engine.buckets.filter((b) => !covered.has(b.id.split("/")[0] ?? "")).filter(hasWindows)
  // The engine's top-level windows and plan are the DEFAULT model's bucket (not the most spent one). When that
  // model's provider has an account, they repeat that account's spend under the engine's name, whatever else is left.
  const { accountPlan: _plan, ...rest } = engine
  const left = buckets.length === 0 || planIsCovered(engine, covered) ? { ...rest, buckets, windows: [] } : { ...engine, buckets }
  return buckets.length > 0 || hasOwnReading(left, covered) ? left : null
}

/** How the providers that report money rather than windows are named on a card of their own. */
const PROVIDER_NAMES: Record<string, string> = { openrouter: "OpenRouter" }

/** An opencode engine's own card: named for its provider when it is nothing but that provider's reading (an OpenRouter key
 *  with no account declared for it), so the card reads as the provider's and not as a second "opencode". */
function engineCardItem(engine: EngineLimitEngineSnapshot): CardItem {
  const provider = engine.name === "opencode" ? engine.providerUsage?.provider : undefined
  const name = provider === undefined ? undefined : PROVIDER_NAMES[provider]
  const alone = provider !== undefined && !(engine.buckets ?? []).some((b) => !b.id.startsWith(`${provider}/`))
  return { key: engine.name, engine, ...(name !== undefined && alone ? { title: name } : {}) }
}

/** One engine's cards when the gateway reports accounts for it: claude's first account is the engine's own reading;
 *  opencode's accounts cover only the providers they name, so its own card stays only while something outside them is metered. */
function accountCardsOf(engine: EngineLimitEngineSnapshot, accounts: EngineLimitAccountSnapshot[]): CardItem[] {
  const own = engine.name === "opencode" ? uncoveredEngine(engine, accounts) : null
  return [
    ...(own ? [engineCardItem(own)] : []),
    ...accounts.map((account) => ({ key: account.account, engine: account, account, title: account.label })),
  ]
}

/**
 * Every configured agent as one card in one grid: an engine on its own, or one
 * card per account (engine + profile) when the gateway reports accounts for it.
 * The gateway has already dropped the engines this instance does not use, so
 * this file only lays the cards out — no group headings, no nested sections.
 */
export function cardsOf(data: EngineLimitsResponse | null): CardItem[] {
  return Object.values(data?.engines ?? {}).flatMap((engine) => {
    const accounts = data?.accounts?.[engine.name]
    return accounts?.length ? accountCardsOf(engine, accounts) : [engineCardItem(engine)]
  })
}

/** As many columns as the pane has room for, not the window: the page may be a narrow pane beside a chat. A column is
 *  never narrower than a card's controls need. */
export const CARD_GRID = "grid auto-rows-fr items-stretch gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))]"

export function EngineCards({ data, now }: { data: EngineLimitsResponse | null; now: number }) {
  const cards = cardsOf(data)

  if (cards.length === 0) {
    return (
      <div className="rounded-[var(--radius-xl)] bg-surface-secondary p-[var(--space-5)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        No configured engines to show.
      </div>
    )
  }

  return (
    <div className={CARD_GRID} data-testid="limits-grid">
      {cards.map(({ key, engine, account, title }) => (
        <EngineCard key={key} engine={engine} now={now} account={account} title={title} />
      ))}
    </div>
  )
}
