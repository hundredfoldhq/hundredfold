import type { EngineLimitAccountSnapshot, EngineLimitEngineSnapshot, EngineLimitsResponse } from "@/lib/api"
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

/** Whether the engine itself says anything of its own once the accounts' providers are taken out: a first reading
 *  still being taken, a window of its own, credits, or the provider's reading of a provider no account covers. */
function hasOwnReading(engine: EngineLimitEngineSnapshot, covered: Set<string>): boolean {
  if (engine.pending || (engine.windows?.length ?? 0) > 0) return true
  return engine.credits?.unlimited === true || Boolean(engine.credits?.balance) || hasUncoveredReading(engine, covered)
}

/** The engine's own card when accounts exist: buckets of providers an account covers belong to that account's card,
 *  so only the rest (an `openrouter/*` bucket, say) stay here. Null when nothing is left: a card that only says
 *  "No quota windows observed yet." beside the accounts' cards is not worth its place. */
function uncoveredEngine(engine: EngineLimitEngineSnapshot, accounts: EngineLimitAccountSnapshot[]): EngineLimitEngineSnapshot | null {
  const covered = new Set(accounts.flatMap((a) => (a.provider === undefined ? [] : [a.provider])))
  if (!engine.buckets?.length) return hasOwnReading(engine, covered) ? engine : null
  const buckets = engine.buckets.filter((b) => !covered.has(b.id.split("/")[0] ?? ""))
  // The engine's top-level windows and plan are the DEFAULT model's bucket (not the most spent one). When that
  // model's provider has an account, they repeat that account's spend under the engine's name, whatever else is left.
  const { accountPlan, ...rest } = engine
  const planModel = accountPlan?.split(" · ")[0]
  const planIsCovered = planModel !== undefined && covered.has(planModel.split("/")[0] ?? "")
  if (buckets.length > 0) {
    return planIsCovered ? { ...rest, buckets, windows: [] } : { ...engine, buckets }
  }
  const left = { ...rest, buckets: [], windows: [] }
  return hasOwnReading(left, covered) ? left : null
}

/** One engine's cards when the gateway reports accounts for it: claude's first account is the engine's own reading;
 *  opencode's accounts cover only the providers they name, so its own card stays only while something outside them is metered. */
function accountCardsOf(engine: EngineLimitEngineSnapshot, accounts: EngineLimitAccountSnapshot[]): CardItem[] {
  const own = engine.name === "opencode" ? uncoveredEngine(engine, accounts) : null
  return [
    ...(own ? [{ key: engine.name, engine: own }] : []),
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
    return accounts?.length ? accountCardsOf(engine, accounts) : [{ key: engine.name, engine }]
  })
}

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
    <div className="grid auto-rows-fr items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="limits-grid">
      {cards.map(({ key, engine, account, title }) => (
        <EngineCard key={key} engine={engine} now={now} account={account} title={title} />
      ))}
    </div>
  )
}
