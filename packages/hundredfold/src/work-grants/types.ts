/**
 * What the host's `grant` command, the gateway and the agent sessions agree on for work grants.
 * The contracts are `specs/021-work-grants/contracts/host.md` and `gateway.md`. Shapes and names only:
 * all three sides import this.
 */

import { envName } from "../shared/codename-env.js";
import { CODENAME } from "../shared/codename.js";

export type GrantBackend = "enforced" | "command";

export interface HeavyRule {
  match: string;
  cpus: number | null;
  runMinutes: number | null;
}

/** One gateway's policy for one host, as `sync` carries it and the host stores it. `null` is unset. */
export interface HostPolicy {
  version: 1;
  backend: GrantBackend;
  grantCpus: number | null;
  grantSize: number | null;
  sessionCpus: number | null;
  sessionsCpus: number | null;
  containerCpus: number | null;
  atOnce: number | null;
  waitMinutes: number | null;
  runMinutes: number | null;
  command: string[] | null;
  wrap: boolean;
  heavy: HeavyRule[];
}

/** The numbers in force on a host, worked out from every gateway's policy there. `null` is no limit. */
export interface EffectivePolicy {
  version: 1;
  backend: GrantBackend;
  grantCpus: number;
  grantSize: number;
  sessionCpus: number | null;
  sessionsCpus: number | null;
  containerCpus: number | null;
  atOnce: number | null;
  waitMinutes: number;
  runMinutes: number;
  command: string[] | null;
}

export const GRANT_STATES = [
  "queued", "running", "finished", "failed", "cancelled", "timed-out", "gave-up", "lost",
] as const;

export type GrantState = (typeof GRANT_STATES)[number];

/** One row of a host's queue, as `grant list --json` and `sync` give it. Times are epoch milliseconds. */
export interface GrantRow {
  /** 16 random hexadecimal characters. */
  id: string;
  /** The place in line: lower asked first. */
  seq: number;
  /** Both null for a person. The session is the caller's claim, never proof of anything. */
  gateway: string | null;
  session: string | null;
  employee: string | null;
  todo: string | null;
  cwd: string;
  /** With secrets removed. */
  command: string;
  requestKey: string;
  cpusAsked: number;
  /** What it was given; null while it waits. */
  cpus: number | null;
  backend: GrantBackend;
  state: GrantState;
  askedAt: number;
  /** When its caller last showed it was still there. */
  seenAt: number;
  startedAt: number | null;
  endedAt: number | null;
  exitCode: number | null;
  cpuMs: number | null;
  reason: string | null;
  callerPid: number;
  callerStart: string;
  unit: string | null;
  bootId: string | null;
  /** Rises on every change a reader should see; part of the cursor of `sync`. */
  revision: number;
}

/** `grant sync`, standard input. */
export interface SyncRequest {
  gateway: string;
  /** Null turns this gateway off on the host. */
  policy: HostPolicy | null;
  /** The one the last answer gave, as it was; empty for every row. */
  cursor: string;
  live: string[];
}

/** CPU used on a host since the previous sample. */
export interface HostLoad {
  at: number;
  cpus: number;
  /** `containers` is null where the host cannot tell. */
  usedMs: { grants: number; sessions: number; containers: number | null; other: number };
  intervalMs: number;
  /**
   * The percentage of the interval in which some work on the host was held up for want of a CPU; null
   * where the host does not report it, and on the first sample.
   */
  waiting: number | null;
}

/** What the last check of a host found. Other states (`off`, `unreachable`, `unchecked`) are the gateway's own. */
export type HostState = "ready" | "not-working";

export interface HostHealth {
  state: HostState;
  reason: string | null;
  checkedAt: number;
  /** The boot it was checked in; a check does not outlive a restart of the host. */
  bootId: string | null;
  /** A fingerprint of the policies it was checked against. */
  policy: string;
}

/** `grant sync`, standard output. */
export interface SyncResponse {
  version: 1;
  state: HostState;
  reason: string | null;
  cpus: number;
  /** Null when no gateway has a policy on the host. */
  effective: EffectivePolicy | null;
  /** How many policies `effective` came from. */
  gateways: number;
  containersLimited: boolean | null;
  /** The absolute words that start this host's command line. */
  cli: string[];
  /** `<database id>:<revision>`: the host's to read, the caller only hands it back. */
  cursor: string;
  /** Whether `grants` is every row the host has: the caller then ends, as lost, what it holds as open and is not there. */
  full: boolean;
  /** Rows changed since the cursor, of every gateway and of people. */
  grants: GrantRow[];
  load: HostLoad;
  /** How many of the `live` sessions have no scope. */
  uncovered: number;
}

export type CheckItemId =
  | "linux-systemd" | "cgroup-v2" | "cpu-delegation" | "limits-hold"
  | "lingering" | "containers-limited" | "command-found";

export interface CheckItem {
  id: CheckItemId;
  ok: boolean;
  detail: string;
  fix: { admin: boolean; commands: string[]; note: string | null } | null;
}

/** `grant check --json`. */
export interface CheckReport {
  ok: boolean;
  backend: GrantBackend;
  cpus: number;
  items: CheckItem[];
}

/** Exit codes of `grant run` besides the command's own. */
export const GRANT_EXIT = { waiting: 75, unavailable: 69, timedOut: 124, cancelled: 130 } as const;

/** Starts every message of our own on standard error. */
export const GRANT_MESSAGE_PREFIX = `${CODENAME} grant:`;

export const GRANT_ENV = {
  /** Given to the work. */
  grantId: envName("GRANT_ID"),
  grantCpus: envName("GRANT_CPUS"),
  /** Given to every session on a host with a backend: `<pid>:<start time>` and the gateway id. */
  enginePid: envName("ENGINE_PID"),
  gateway: envName("GRANTS_GATEWAY"),
  /** Given by the prelude, for code inside an engine that cannot find the state folder as `grant run` does. */
  stateDir: envName("GRANTS_STATE_DIR"),
  /** What the engine's command line says about permission rules, as JSON, for the hook relay. */
  commandLine: envName("GRANT_COMMAND_LINE"),
  /** The words that start `hundredfold` on the host, as JSON, for the OpenCode plugin. */
  cli: envName("GRANT_CLI"),
  /** Given to some sessions by the gateway: the longest `grant run` waits there, whatever it was asked. */
  maxWaitMinutes: envName("GRANT_MAX_WAIT_MINUTES"),
  /** Given to a session once it is inside its allowance. */
  sessionCpus: envName("SESSION_CPUS"),
  sessionUnit: envName("SESSION_UNIT"),
} as const;

/** Set to the grant's CPU count on an enforced host, unless the caller already set them. */
export const GRANT_CPU_VARIABLES = [
  "CARGO_BUILD_JOBS", "CMAKE_BUILD_PARALLEL_LEVEL", "GOMAXPROCS", "OMP_NUM_THREADS",
  "PYTEST_XDIST_AUTO_NUM_WORKERS", "VITEST_MAX_WORKERS",
] as const;

/** The systemd user units. A test passes a prefix of its own, so it never touches the real ones. */
export function grantUnitNames(prefix: string = CODENAME) {
  return {
    grantsSlice: `${prefix}-grants.slice`,
    sessionsSlice: `${prefix}-sessions.slice`,
    grantScope: (grantId: string): string => `${prefix}-grant-${grantId}.scope`,
    /** `random` is new for every start: a child left behind keeps the old name taken. */
    sessionScope: (gateway: string, sessionId: string, random: string): string =>
      `${prefix}-session-${gateway}-${sessionId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)}-${random}.scope`,
    daemonScope: (random: string): string => `${prefix}-daemon-${random}.scope`,
  };
}
