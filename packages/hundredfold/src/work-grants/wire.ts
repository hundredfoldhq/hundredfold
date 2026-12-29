/**
 * What the work grant routes answer (specs/021-work-grants/contracts/gateway.md, "API"). Times are ISO 8601 strings,
 * `stepMs` is milliseconds, and load is in CPUs.
 */
import type { WorkGrantsBackend, WorkGrantsHeavyRule } from "./config.js";

export type WorkGrantState = "queued" | "running" | "finished" | "failed" | "cancelled" | "timed-out" | "gave-up" | "lost";

export type WorkGrantHostState = "off" | "ready" | "not-working" | "unreachable" | "unchecked";

export interface WorkGrant {
  id: string;
  host: string;
  /** False for another gateway's grant and for a person's. */
  mine: boolean;
  command: string;
  cwd: string;
  /** Null for a person's. */
  session: string | null;
  sessionTitle: string | null;
  employee: string | null;
  todo: string | null;
  cpusAsked: number | null;
  cpus: number | null;
  backend: Exclude<WorkGrantsBackend, "off">;
  state: WorkGrantState;
  askedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  cpuMs: number | null;
  reason: string | null;
  /** 1 for the next to start; null when not waiting. */
  place: number | null;
}

/** A host's numbers, as `config.yaml` says them or as the host works them out. Null is unset. */
export interface WorkGrantNumbers {
  backend: WorkGrantsBackend | null;
  grantCpus: number | null;
  grantSize: number | null;
  sessionCpus: number | null;
  sessionsCpus: number | null;
  containerCpus: number | null;
  atOnce: number | null;
  waitMinutes: number | null;
  runMinutes: number | null;
  command: string[] | null;
}

/** CPUs in use, by what used them. `containers` is null where the host cannot tell. */
export interface WorkGrantLoad {
  grants: number;
  sessions: number;
  containers: number | null;
  other: number;
}

export interface WorkGrantHost {
  host: string;
  label: string;
  backend: WorkGrantsBackend;
  state: WorkGrantHostState;
  reason: string | null;
  cpus: number | null;
  configured: WorkGrantNumbers;
  effective: WorkGrantNumbers | null;
  /** How many gateways' policies the effective one is made from. */
  gateways: number;
  containersLimited: boolean | null;
  /** Running sessions of this gateway on the host that have no allowance yet. */
  uncovered: number;
  sampledAt: string | null;
  /** The newest sample's load. */
  now: WorkGrantLoad | null;
  running: WorkGrant[];
  waiting: WorkGrant[];
}

export interface WorkGrantsOverview {
  enabled: boolean;
  wrap: boolean;
  heavy: { defaults: WorkGrantsHeavyRule[]; add: WorkGrantsHeavyRule[]; remove: string[] };
  /** The engines on which heavy commands are wrapped by themselves. */
  wrapsOn: string[];
  hosts: WorkGrantHost[];
}

export interface WorkGrantsHostHistory {
  host: string;
  /** A gap in measuring is a missing point, never a zero. */
  load: Array<WorkGrantLoad & { at: string }>;
  counts: Array<{ at: string; running: number; waiting: number }>;
  grants: WorkGrant[];
}

export type WorkGrantsRange = "1h" | "24h" | "7d";

export interface WorkGrantsHistory {
  from: string;
  to: string;
  stepMs: number;
  hosts: WorkGrantsHostHistory[];
}

/** `hundredfold grant check --json` of one host, passed on as it is. */
export interface WorkGrantCheck {
  ok: boolean;
  backend: string;
  cpus: number | null;
  items: Array<{ id: string; ok: boolean; detail: string; fix: { admin: boolean; commands: string[]; note: string } | null }>;
}
