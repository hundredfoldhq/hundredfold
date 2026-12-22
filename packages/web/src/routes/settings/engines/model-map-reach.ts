import { fallbackGroupOf, fallbackLinkOf, type FallbackLink } from "@hundredfold/fallback-chain-wire"
import type { Employee } from "@/lib/api"
import { accountEntriesFor, accountNames, chainEntriesFor, type EnginesConfig, type SessionsFallbackConfig } from "./chain-model"
import { engineDisplayName } from "@/lib/engine-names"

/**
 * Which hops read `engines.<engine>.fallbackModelMap`, as the gateway makes them:
 *
 * - A link naming a model runs that model; nothing is mapped.
 * - A link to another engine, a declared Claude account included, maps the session's model through the map of the engine
 *   it is leaving, which is the chain's own engine or an earlier link's.
 * - A Claude session moving onto another account maps it through its own account's map: `engines.claude.fallbackModelMap`
 *   for the gateway's own login. A declared account, or an agent's own profile, has its own, and an agent on another host
 *   has none. An account link reads no other engine's map in a chain that starts on Claude.
 * - The account boost starts another engine's new sessions on Claude through that engine's map.
 */

/** One chain, and who follows it. */
export interface MapChain {
  /** The engine its sessions start on. */
  engine: string
  entries: readonly unknown[] | undefined
  /** The chain is followed by sessions on the gateway's own Claude login, so an account swap reads Claude's map. */
  accountSwapsReadMap: boolean
}

export interface MapUse {
  from: string
  landing: string
  kind: "engine" | "account"
}

/** A chain's links in order, a group's members in place. An opencode group member carries the session's model key, not a mapped one. */
export function linksOfChain(entries: readonly unknown[] | undefined): FallbackLink[] {
  return (entries ?? []).flatMap((entry) => {
    const written = fallbackGroupOf(entry)
    if (written) return written.group.filter((link) => link.engine !== "opencode")
    return fallbackLinkOf(entry) ?? []
  })
}

/** The use one unnamed-model link makes of the map of a session on `from`, if any. */
function useOf(from: string, link: FallbackLink, chain: MapChain): MapUse | undefined {
  const toAccount = link.engine === "claude" && link.profile !== undefined
  if (toAccount && chain.engine === "claude") {
    return from === "claude" && chain.accountSwapsReadMap ? { from, landing: "claude", kind: "account" } : undefined
  }
  return from !== link.engine ? { from, landing: link.engine, kind: "engine" } : undefined
}

export function mapUses(chain: MapChain): MapUse[] {
  const passed = new Set([chain.engine])
  return linksOfChain(chain.entries).flatMap((link) => {
    const uses = link.model === undefined ? [...passed].flatMap((from) => useOf(from, link, chain) ?? []) : []
    passed.add(link.engine)
    return uses
  })
}

/** The engines a chain of `engine` carries a mapped model onto: its links to another engine that leave the model unnamed. */
export function substituteChainFor(engines: EnginesConfig | undefined, engine: string): string[] {
  return mapUses({ engine, entries: chainEntriesFor(engines, engine), accountSwapsReadMap: false })
    .filter((use) => use.from === engine)
    .map((use) => use.landing)
}

export interface MapReach {
  /** Where the card's own chain carries a mapped model on another engine; null when it never leaves the engine. */
  substitute: string | null
  /** The card's own chain swaps onto another Claude account, which reads the map too. */
  accountSwaps: boolean
  /** Who else reads the map, when the card's own chain does not. */
  elsewhere: { by: string; landing: string } | null
  /** The card's own chain has a link at all. */
  chained: boolean
}

export interface MapReachInputs {
  engines: EnginesConfig | undefined
  sessions: SessionsFallbackConfig | undefined
  /** Every engine the gateway knows. */
  engineNames: string[]
  employees: Employee[]
  /** An account boost is on and not paused. */
  boosted: boolean
}

/** An engine's chain as it runs: the deprecated `rateLimitStrategy: fallback` pair still writes Claude's when it has none. */
function engineEntries({ engines, sessions }: MapReachInputs, engine: string): readonly unknown[] {
  const section = engines?.[engine]
  const unwritten = typeof section !== "object" || section.fallback === undefined
  if (engine === "claude" && unwritten && sessions?.rateLimitStrategy === "fallback") {
    return [sessions.fallbackEngine ?? "codex"]
  }
  return chainEntriesFor(engines, engine)
}

function engineMapChain(inputs: MapReachInputs, engine: string): MapChain {
  return { engine, entries: engineEntries(inputs, engine), accountSwapsReadMap: engine === "claude" }
}

/** Every chain but `engine`'s own, with the words for whose it is. */
function otherChains(inputs: MapReachInputs, engine: string): { by: string; chain: MapChain }[] {
  const engines = inputs.engineNames.filter((name) => name !== engine)
    .map((name) => ({ by: `the ${engineDisplayName(name)} chain`, chain: engineMapChain(inputs, name) }))
  const accounts = accountNames(inputs.engines).map((name) => ({
    by: "an account's chain",
    chain: { engine: "claude", entries: accountEntriesFor(inputs.engines, name), accountSwapsReadMap: false },
  }))
  const agents = inputs.employees.filter((agent) => agent.fallback !== undefined).map((agent) => ({
    by: "an agent's own chain",
    chain: { engine: agent.engine, entries: agent.fallback, accountSwapsReadMap: agent.engine === "claude" && !agent.claudeProfile && !agent.remoteHost },
  }))
  return [...engines, ...accounts, ...agents]
}

function elsewhere(inputs: MapReachInputs, engine: string): MapReach["elsewhere"] {
  for (const { by, chain } of otherChains(inputs, engine)) {
    const use = mapUses(chain).find((candidate) => candidate.from === engine)
    if (use) return { by, landing: use.landing }
  }
  return inputs.boosted && engine !== "claude" ? { by: "the account boost", landing: "claude" } : null
}

export function mapReach(inputs: MapReachInputs, engine: string): MapReach {
  const own = engineMapChain(inputs, engine)
  const uses = mapUses(own).filter((use) => use.from === engine)
  const substitute = uses.find((use) => use.kind === "engine")?.landing ?? null
  const accountSwaps = uses.some((use) => use.kind === "account")
  return {
    substitute,
    accountSwaps,
    elsewhere: substitute || accountSwaps ? null : elsewhere(inputs, engine),
    chained: (own.entries?.length ?? 0) > 0,
  }
}

/** The engine whose models a mapping's target is picked from; null when nothing reads the map. */
export function targetEngineOf(reach: MapReach, engine: string): string | null {
  return reach.substitute ?? (reach.accountSwaps ? engine : reach.elsewhere?.landing ?? null)
}
