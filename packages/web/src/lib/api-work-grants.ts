import { get, post } from "@/lib/api"

/**
 * The work grants reads and the two actions on them, in the shapes of `specs/021-work-grants/contracts/`
 * (gateway.md for the routes, host.md for `check`). The types are spelled here because nothing runtime crosses
 * from the gateway package into the bundle. Times are epoch milliseconds; CPU figures are CPUs, not percent.
 */

export type WorkBackend = "off" | "enforced" | "command"

export type HostState = "off" | "ready" | "not-working" | "unreachable" | "unchecked"

export type GrantState = "queued" | "running" | "finished" | "failed" | "cancelled" | "timed-out" | "gave-up" | "lost"

export interface Grant {
  id: string
  host: string
  /** False for another gateway's grant. */
  mine: boolean
  command: string
  cwd: string | null
  /** Null for a person's grant. */
  session: string | null
  sessionTitle: string | null
  employee: string | null
  todo: string | null
  cpusAsked: number | null
  cpus: number | null
  backend: Exclude<WorkBackend, "off">
  state: GrantState
  askedAt: number
  startedAt: number | null
  endedAt: number | null
  exitCode: number | null
  cpuMs: number | null
  reason: string | null
  /** Position in the host's queue, from 1, while waiting. */
  place: number | null
}

/** One load sample: CPUs in use. `containers` is null where the host cannot tell. */
export interface LoadPoint {
  at: number
  grants: number
  sessions: number
  containers: number | null
  other: number
}

/** The latest sample. `waiting` is the share of the time, in percent, that some work was held up for want of a CPU;
 *  null where the host does not report it. */
export interface NowSample extends LoadPoint {
  waiting: number | null
}

export interface CountPoint {
  at: number
  running: number
  waiting: number
}

/** The numbers of one host, as `config.yaml` says them (unset as null) or as the host works them out. */
export interface HostPolicy {
  backend: WorkBackend
  grantCpus: number | null
  grantSize: number | null
  sessionCpus: number | null
  sessionsCpus: number | null
  containerCpus: number | null
  atOnce: number | null
  waitMinutes: number | null
  runMinutes: number | null
  command: string[] | null
}

export interface WorkHost {
  host: string
  label: string
  backend: WorkBackend
  state: HostState
  reason: string | null
  cpus: number | null
  configured: Partial<HostPolicy>
  /** Null before the host has answered once. */
  effective: Partial<HostPolicy> | null
  /** How many gateways' policies the effective numbers came from. */
  gateways: number | null
  containersLimited: boolean | null
  /** Running sessions that have no limit until they next start. */
  uncovered: number | null
  sampledAt: number | null
  now: NowSample | null
  running: Grant[]
  waiting: Grant[]
}

export interface HeavyRule {
  match: string
  cpus?: number | null
  runMinutes?: number | null
}

export interface WorkGrants {
  enabled: boolean
  wrap: boolean
  heavy: { defaults: HeavyRule[]; add: HeavyRule[]; remove: string[] }
  wrapsOn: string[]
  hosts: WorkHost[]
}

export type HistoryRange = "1h" | "24h" | "7d"

export interface HostHistory {
  host: string
  load: LoadPoint[]
  counts: CountPoint[]
  grants: Grant[]
}

export interface WorkHistory {
  from: number
  to: number
  stepMs: number
  hosts: HostHistory[]
}

export interface CheckItem {
  id: string
  ok: boolean
  detail: string
  fix: { admin: boolean; commands: string[]; note: string | null } | null
}

export interface HostCheck {
  ok: boolean
  backend: WorkBackend
  cpus: number | null
  items: CheckItem[]
}

export function getWorkGrants(init?: RequestInit): Promise<WorkGrants> {
  return get<WorkGrants>("/api/work-grants", init)
}

export function getWorkHistory(range: HistoryRange, init?: RequestInit): Promise<WorkHistory> {
  return get<WorkHistory>(`/api/work-grants/history?range=${range}`, init)
}

export function cancelGrant(host: string, id: string): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>(`/api/work-grants/${encodeURIComponent(host)}/${encodeURIComponent(id)}/cancel`)
}

export function checkHost(host: string): Promise<HostCheck> {
  return post<HostCheck>(`/api/work-grants/hosts/${encodeURIComponent(host)}/check`)
}
