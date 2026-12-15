// The `/api/engines` registry, apart from the client that fetches it: adding a
// field here should not mean touching the file every other call lives in.
// Re-exported from `lib/api` so the existing importers are unchanged.

import type { EffortMechanism } from "@hundredfold/effort-mechanism"

export interface ModelInfo {
  id: string;
  label: string;
  supportsEffort: boolean;
  effortLevels: string[];
  contextWindow?: number;
  /** Model is in the engine's featured set — shown by default in the picker. */
  featured?: boolean;
  /** opencode: the declared account (`engines.opencode.accounts` name) this model is served through. */
  account?: string;
}
/** Whether an engine can serve a turn right now, beside the installed
 *  availability the registry reports. Advisory: an engine with no reading is
 *  healthy, and a stale reading only reorders a chain, never refuses a turn. */
export interface EngineHealth {
  state: "ok" | "exhausted" | "degraded";
  /** ISO. The reopening the engine itself stated, verbatim. */
  until?: string;
  /** The binding quota window as telemetry names it (`5h`, `7d`), when it does. */
  window?: string;
  reason?: string;
  observedAt?: string;
}
/** opencode's own model switching (a rate-limit plugin on the host), as `/api/engines` reports it, so the dashboard
 *  can say the host would fall back twice. `sources` are the operator's own paths: counted here, never shown. */
export interface InternalFallbackStatus {
  detected: boolean;
  /** The gateway runs opencode with the plugin switched off. Never, today. */
  neutralised: boolean;
  sources: string[];
  /** The remote hosts' share of `sources`, by host label. */
  remote?: Array<{ host: string; sources: string[] }>;
}
export interface EngineRegistryEntry {
  name: string;
  available: boolean;
  /** A remote host employees run on has this engine, or has not been read and may. */
  onRemoteHost?: boolean;
  defaultModel: string;
  effortMechanism: EffortMechanism;
  models: ModelInfo[];
  supportsPty?: boolean; // interactive PTY/CLI view (`/ws/pty`)
  ptyLockedDuringTurn?: boolean; // the view switch locks while a turn runs
  health?: EngineHealth;
  /** opencode only; absent from a gateway that does not report it. */
  internalFallback?: InternalFallbackStatus;
}
export interface EnginesResponse {
  default: string;
  engines: Record<string, EngineRegistryEntry>;
}

/** The engines a picker offers: the installed ones (on a remote host too, where the choice can run there), and the
 *  one already chosen, so a stored choice is never shown as another. */
export function engineChoices(reg: EnginesResponse | undefined, chosen: string | undefined, remoteToo = false): EngineRegistryEntry[] {
  return Object.values(reg?.engines ?? {}).filter((e) => e.available || (remoteToo && e.onRemoteHost) || e.name === chosen)
}
