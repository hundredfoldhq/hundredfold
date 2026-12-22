import { useEffect, useMemo, useRef } from "react"
import { useQuery } from "@tanstack/react-query"
import { useSearchParams } from "react-router-dom"
import { useModelRegistry } from "@/hooks/use-model-registry"
import { findSubject, useFallbackChains } from "@/hooks/use-fallback-chains"
import { Section } from "../shared"
import { AccountCard, EngineCard, RemoteAccountCard } from "./engine-card"
import { OpencodeAccountsList } from "./opencode-accounts"
import { AccountLabelsContext, AccountProvidersContext } from "@/hooks/account-labels"
import { LegacyFallbackRow } from "./legacy-row"
import { AccountBoostBanner } from "@/components/account-boost"
import type { ChainBodyProps } from "./chain-body"
import {
  accountEntriesFor,
  accountNames,
  allAccountNames,
  chainEntriesFor,
  legacyFallbackEngine,
  legacyMigrationMutations,
  modelMapFor,
  opencodeAccounts,
  remoteAccounts,
  type EnginesConfig,
  type SessionsFallbackConfig,
} from "./chain-model"
import { writeLinks, type OpencodeAccountRef } from "./chain-links"
import { linksOfChain, mapReach, type MapReachInputs } from "./model-map-reach"
import { chainNameOf } from "./chain-editor"
import { mapConfigValue, type ServedModels } from "./model-map-model"
import { api, type EnginesResponse } from "@/lib/api"
import { useAccountBoost } from "@/hooks/use-account-boost"
import { queryClient } from "@/lib/query-client"
import { queryKeys } from "@/lib/query-keys"
import { revealElement } from "@/lib/reveal-element"
import type { FallbackChainsResponse } from "@hundredfold/fallback-chain-wire"

interface EnginesSectionProps {
  engines: EnginesConfig | undefined
  sessions: SessionsFallbackConfig | undefined
  /** The Settings page's config setter; each call schedules the PUT. */
  onChange: (path: string[], value: unknown) => void
}

interface SectionContext {
  engines: EnginesConfig | undefined
  registry: EnginesResponse
  chains: FallbackChainsResponse | undefined
  chainsFailed: boolean
  onChange: EnginesSectionProps["onChange"]
  /** What decides who reads each engine's model map. */
  reach: MapReachInputs
}

/** The declared opencode accounts as the chain editors and diagrams read them: name and provider, as config states them. */
function declaredOpencodeAccounts(ctx: SectionContext): OpencodeAccountRef[] {
  return opencodeAccounts(ctx.engines).map(([name, a]) => ({ name, provider: a.provider ?? name }))
}

function bodyForEngine(name: string, ctx: SectionContext): ChainBodyProps {
  return {
    entries: chainEntriesFor(ctx.engines, name),
    subject: findSubject(ctx.chains?.subjects, "engine", name),
    chainsFailed: ctx.chainsFailed,
    chainName: chainNameOf(name),
    ownEngine: name,
    self: { engine: name },
    where: `engines.${name}.fallback`,
    waitsAs: name === "claude" ? "Claude" : chainNameOf(name).replace(/ chain$/, ""),
    fields: { registry: ctx.registry, profiles: accountNames(ctx.engines), knownProfiles: allAccountNames(ctx.engines), opencodeAccounts: declaredOpencodeAccounts(ctx) },
    onChange: (links) => ctx.onChange(["engines", name, "fallback"], writeLinks(chainEntriesFor(ctx.engines, name), links)),
  }
}

function bodyForAccount(account: string, ctx: SectionContext): ChainBodyProps {
  return {
    entries: accountEntriesFor(ctx.engines, account),
    subject: findSubject(ctx.chains?.subjects, "account", account),
    chainsFailed: ctx.chainsFailed,
    chainName: chainNameOf("claude", account),
    ownEngine: "claude",
    self: { engine: "claude", profile: account },
    where: `engines.claude.accounts.${account}.fallback`,
    waitsAs: `Claude · ${account}`,
    fields: { registry: ctx.registry, profiles: accountNames(ctx.engines), knownProfiles: allAccountNames(ctx.engines), opencodeAccounts: declaredOpencodeAccounts(ctx) },
    onChange: (links) => ctx.onChange(["engines", "claude", "accounts", account, "fallback"], writeLinks(accountEntriesFor(ctx.engines, account), links)),
  }
}

function mapFor(name: string, ctx: SectionContext) {
  const entries = Object.values(ctx.registry.engines)
  const served: ServedModels = Object.fromEntries(entries.map((e) => [e.name, e.models.map((m) => m.id)]))
  const links = linksOfChain(chainEntriesFor(ctx.engines, name))
  return {
    reach: mapReach(ctx.reach, name),
    everyLinkNamesModel: links.length > 0 && links.every((link) => link.model !== undefined),
    pairs: modelMapFor(ctx.engines, name),
    served,
    defaultModels: Object.fromEntries(entries.map((e) => [e.name, e.defaultModel])),
    onChange: (pairs: [string, string][]) => ctx.onChange(["engines", name, "fallbackModelMap"], mapConfigValue(pairs)),
  }
}

/** Every engine the gateway knows, healthy or not, with the chain its turns fall
 *  through to, and under Claude one card for each declared account. Uninstalled
 *  engines are listed rather than hidden: an operator deciding what to fall back
 *  to needs to see the one that is not there yet. */
export function EnginesSection({ engines, sessions, onChange }: EnginesSectionProps) {
  const { data: registry } = useModelRegistry()
  if (!registry || Object.keys(registry.engines ?? {}).length === 0) return null
  return <EnginesBody engines={engines} sessions={sessions} onChange={onChange} registry={registry} />
}

/** The card of the chain an address names: an engine, or `claude:<account>`, as config spells a chain. */
function chainCard(section: HTMLElement | null, chain: string): HTMLElement | null {
  const account = chain.startsWith("claude:") ? chain.slice("claude:".length) : null
  const cards = section?.querySelectorAll<HTMLElement>(account === null ? "[data-engine-card]" : "[data-account-card]") ?? []
  return [...cards].find((card) => (account === null ? card.dataset.engineCard === chain : card.dataset.accountCard === account)) ?? null
}

/**
 * `?chain=<name>` (the chat inspector's "Edit chain") brings that chain's card into view. It waits for the gateway's
 * reading of the chains, which changes the cards' heights, and is spent once answered, so the same link works again.
 */
function useRevealedChain(settled: boolean) {
  const section = useRef<HTMLDivElement>(null)
  const [params, setParams] = useSearchParams()
  const chain = params.get("chain")
  useEffect(() => {
    if (!chain || !settled) return
    revealElement(chainCard(section.current, chain))
    setParams((current) => {
      const next = new URLSearchParams(current)
      next.delete("chain")
      return next
    }, { replace: true })
  }, [chain, settled, setParams])
  return section
}

/** The agents and the account boost, for the chains off this page that read a model map. Both are advisory: unread, they count as none. */
function useMapReachInputs({ engines, sessions }: Pick<EnginesSectionProps, "engines" | "sessions">, registry: EnginesResponse): MapReachInputs {
  // The app's own client, named outright: the Settings page also renders where no provider is mounted around it.
  const { data: org } = useQuery({ queryKey: queryKeys.org.all, queryFn: () => api.getOrg(), staleTime: 60_000 }, queryClient)
  const boost = useAccountBoost().data?.boost
  return {
    engines,
    sessions,
    engineNames: Object.keys(registry.engines),
    employees: org?.employees ?? [],
    boosted: Boolean(boost) && boost?.status !== "paused",
  }
}

/** The section once the registry is known: reads the gateway's view of the chains beside it. */
function EnginesBody({ engines, sessions, onChange, registry }: EnginesSectionProps & { registry: EnginesResponse }) {
  const { data: chains, isError: chainsFailed } = useFallbackChains()
  const section = useRevealedChain(chains !== undefined || chainsFailed)
  const reach = useMapReachInputs({ engines, sessions }, registry)
  const ctx: SectionContext = { engines, registry, chains, chainsFailed, onChange, reach }
  const legacy = legacyFallbackEngine(sessions)
  const accountLabels = useMemo(
    () => Object.fromEntries(opencodeAccounts(engines).map(([name, a]) => [name, a.label ?? name])),
    [engines],
  )

  const builtInProviders = useMemo(
    () => Object.fromEntries(opencodeAccounts(engines).filter(([, a]) => a.base === undefined).map(([name, a]) => [a.provider ?? name, name])),
    [engines],
  )

  return (
    <AccountLabelsContext.Provider value={accountLabels}>
    <AccountProvidersContext.Provider value={builtInProviders}>
    <Section title="Engine Fallbacks">
      <div ref={section}>
        <AccountBoostBanner />
        {Object.values(registry.engines).map((entry) => (
          <div key={entry.name} className="flex flex-col gap-[var(--space-3)] border-t border-[var(--separator)] py-[var(--space-3)] first:border-t-0">
            <EngineCard entry={entry} body={bodyForEngine(entry.name, ctx)} map={mapFor(entry.name, ctx)} />
            {entry.name === "opencode" && opencodeAccounts(engines).length > 0 && (
              <OpencodeAccountsList accounts={opencodeAccounts(engines)} />
            )}
            {entry.name === "claude" && allAccountNames(engines).map((account) => {
              const remote = remoteAccounts(engines).find((r) => r.name === account)
              return remote
                ? <RemoteAccountCard key={account} account={remote} />
                : <AccountCard key={account} name={account} body={bodyForAccount(account, ctx)} />
            })}
          </div>
        ))}
        {legacy && (
          <LegacyFallbackRow
            engine={legacy}
            onMigrate={() => {
              for (const mutation of legacyMigrationMutations(legacy)) onChange(mutation.path, mutation.value)
            }}
          />
        )}
      </div>
    </Section>
    </AccountProvidersContext.Provider>
    </AccountLabelsContext.Provider>
  )
}
