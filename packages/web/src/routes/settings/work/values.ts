import type { HostPolicy, WorkBackend } from "@/lib/api-work-grants"

/** `workGrants` as config.yaml holds it (contracts/gateway.md). A null is how a save removes a key. */
export interface HostConfig {
  backend?: WorkBackend | null
  grantCpus?: number | null
  grantSize?: number | null
  sessionCpus?: number | null
  sessionsCpus?: number | null
  containerCpus?: number | null
  atOnce?: number | null
  waitMinutes?: number | null
  runMinutes?: number | null
  command?: string[] | null
}

export interface HeavyAdd {
  match: string
  cpus?: number
  runMinutes?: number
}

export interface WorkGrantsConfig {
  enabled?: boolean
  wrap?: boolean
  hosts?: Record<string, HostConfig | null>
  heavy?: { add?: HeavyAdd[]; remove?: string[] }
}

export type NumberKey = "grantCpus" | "grantSize" | "sessionCpus" | "sessionsCpus" | "containerCpus" | "atOnce" | "waitMinutes" | "runMinutes"

/** What an unset number comes to on a host with `cpus` CPUs, as the host works it out. */
export function defaultFor(key: NumberKey, cpus: number | null): number | null {
  if (key === "waitMinutes") return 25
  if (key === "runMinutes") return 60
  if (key === "atOnce" || !cpus) return null
  const share = (part: number, least: number) => Math.max(least, Math.floor(cpus * part))
  if (key === "grantCpus") return share(1 / 2, 1)
  if (key === "grantSize") return share(1 / 8, 2)
  if (key === "sessionCpus") return share(1 / 16, 1)
  return share(3 / 16, 1)
}

/** The number this gateway asks for: the one in the file, else the host's default. 0 means no limit. */
export function asked(config: HostConfig, key: NumberKey, cpus: number | null): number | null {
  return config[key] ?? defaultFor(key, cpus)
}

export interface Budget {
  /** CPUs promised: grants, all sessions and containers. */
  promised: number
  /** What is left; negative when more is promised than the host has. */
  free: number
  parts: number[]
  /** A share with no limit. */
  unbounded: string[]
  /** More is promised than there is, or agent sessions have no limit at all. */
  atRisk: boolean
}

/** What a host's numbers add up to: each as this gateway sets it, else as the host has it in force. */
export function budgetOf(config: HostConfig, effective: Partial<HostPolicy> | null, cpus: number, containersLimited: boolean | null): Budget {
  const share = (key: "grantCpus" | "sessionsCpus" | "containerCpus") => config[key] ?? effective?.[key] ?? defaultFor(key, cpus) ?? 0
  const sessions = share("sessionsCpus")
  const containers = share("containerCpus")
  const unbounded: string[] = []
  if (sessions === 0) unbounded.push("agent sessions")
  if (!containersLimited || containers === 0) unbounded.push("containers")
  const parts = [share("grantCpus"), sessions, containers].filter((part) => part > 0)
  const promised = parts.reduce((sum, part) => sum + part, 0)
  return { promised, free: cpus - promised, parts, unbounded, atRisk: promised > cpus || sessions === 0 }
}

/** Numbers each gateway keeps as its own on a shared host; the rest are the smallest any gateway asks for. */
const OWN: readonly NumberKey[] = ["waitMinutes", "runMinutes"]

const sharedWith = (gateways: number | null, key: NumberKey): boolean => (gateways ?? 0) > 1 && !OWN.includes(key)

/** The smaller number another gateway holds the host to, when that is not this one's. */
export function inForce(config: HostConfig, effective: Partial<HostPolicy> | null, gateways: number | null, key: NumberKey, cpus: number | null): number | null {
  if (!effective || !sharedWith(gateways, key)) return null
  const held = effective[key]
  const mine = asked(config, key, cpus)
  if (held === null || held === undefined || held === 0) return null
  return mine === null || mine === 0 || held < mine ? held : null
}

interface Splitting {
  words: string[]
  word: string | null
  quote: string | null
}

function takeChar(state: Splitting, char: string): void {
  if (state.quote) {
    if (char === state.quote) state.quote = null
    else state.word += char
  } else if (char === "'" || char === '"') {
    state.quote = char
    state.word ??= ""
  } else if (/\s/.test(char)) {
    if (state.word !== null) state.words.push(state.word)
    state.word = null
  } else state.word = (state.word ?? "") + char
}

/** A command line as its words: spaces part them, quotes keep them together. Null for a quote left open. */
export function splitWords(line: string): string[] | null {
  const state: Splitting = { words: [], word: null, quote: null }
  for (const char of line) takeChar(state, char)
  if (state.quote) return null
  return state.word === null ? state.words : [...state.words, state.word]
}

export function joinWords(words: readonly string[]): string {
  return words.map((word) => (word === "" || /[\s'"]/.test(word) ? (word.includes("'") ? `"${word}"` : `'${word}'`) : word)).join(" ")
}
