import type { EngineLimitEngineSnapshot, EngineLimitWindow } from "@/lib/api"

/** How current a reading is, as the gateway's limits feed says it. Both absent on a current one. */
export interface EngineLimitReadState {
  /** The first reading is still being taken. */
  pending?: true
  /** What is shown is not current: fixed copy from the gateway saying why. */
  outOfDate?: string
}

/**
 * What the provider itself reports of a plan's usage (OpenCode Go's usage API), beside the figures hundredfold meters from
 * its own turn ledger. `unavailable` carries fixed copy saying why there is no reading: the card shows it instead of a zero.
 */
export interface ProviderUsage {
  /** The provider id the reading is for. */
  provider?: string
  source: string
  status: "ok" | "unavailable"
  fetchedAt: string
  /** 5h / 7d / 30d with the provider's percentages; `limited` is its own rate-limited flag. */
  windows?: (EngineLimitWindow & { limited?: boolean })[]
  /** Only when a monthly allowance is configured: the provider reports percentages, not dollars. */
  monthlyLimitUsd?: number
  consumedUsd?: number
  remainingUsd?: number
  /** A provider that meters credit instead of percentages (OpenRouter) reports money here and has no windows. */
  credit?: ProviderCredit
  unavailable?: { code: string; message: string }
}

/** What a credit-metered provider reports, in dollars. */
export interface ProviderCredit {
  /** What this key has spent. */
  keyUsedUsd: number
  /** The spending limit set on the key, when it has one, and what is left of it. */
  keyLimitUsd?: number
  keyRemainingUsd?: number
  /** The account's credits as bought, used and left; absent when the provider would not say. */
  totalUsd?: number
  usedUsd?: number
  remainingUsd?: number
}

/** A local Claude account's weekly 5-hour limit reset. Mirrors the gateway's `WeeklyResetView`. */
export interface WeeklyResetView {
  enabled: boolean
  /** `unknown` includes "nothing tried yet": whether a reset is available cannot be read. */
  state: "unknown" | "used" | "not-offered" | "unrecognised" | "needs-person" | "uncertain"
  lastUsedAt?: string
  nextAvailableAt?: string
}

export type DatedResetKind = "five_hour" | "weekly" | "fable" | "full"

/** One one-off limit reset with a use-by date. */
export interface DatedReset {
  id: string
  kind: DatedResetKind
  /** ISO. */
  useBy: string
  source: "entered" | "claude"
  needsLimit?: boolean
  state: "held" | "used" | "expired" | "uncertain" | "needs-person"
  /** Held, but already tried once, so automatic use will not take it again. */
  remindOnly?: boolean
}

/** A local Claude account's one-off resets. Mirrors the gateway's `DatedResetsView`. */
export interface DatedResetsView {
  autoUse: boolean
  offered: "unknown" | "yes" | "no"
  checkedAt?: string
  resets: DatedReset[]
}

/**
 * One account's snapshot on the Engines page, for an engine with more than one
 * account. A leaf beside `api.ts`, which is at its size budget. Mirrors the
 * gateway's `accounts` block on `GET /api/engine-limits`.
 */
export interface EngineLimitAccountSnapshot extends EngineLimitEngineSnapshot {
  /** The account key: "claude" (default), "claude:<8hex>" or "claude@<user>@<host>[:<8hex>]". */
  account: string
  /** What the card is called: the default's own name, a profile or declared name, or "user@host". */
  label: string
  location: { kind: "local" } | { kind: "remote"; host: string }
  /** The employees on this account; may be empty, as it is for the default. */
  employees: string[]
  /** No live reading: an expired token, a locked remote Keychain, or a host never read. */
  noReading?: true
  /** The remote host is asleep or unreachable; `windows` and `refreshedAt` are its last reading, if any. */
  hostUnreachable?: true
  /** Health recorded this account at its limit; `until` is the ISO reset. */
  exhausted?: { until?: string }
  /** opencode accounts only (the fields below): the provider id chains name, `<provider>/<model>`. */
  provider?: string
  /** The provider this account clones; absent for a built-in provider declared for a name. */
  base?: string
  /** The variable's name, never its value. */
  keyEnv?: string
  /** With `base`: whether `keyEnv` is set in the gateway's environment. */
  keySet?: boolean
  /** The provider's last refusal; arrives with failure classification. */
  lastFailure?: { class: "quota" | "auth" | "model-access"; at: string; reason?: string }
  /** When health stops holding the provider: `recheckAt`, else `until`. */
  nextTryAt?: string
  /** The account's doctor problems. */
  problems?: string[]
}

export type EngineLoginState = "ok" | "expiring" | "expired" | "refused" | "unknown"

/**
 * One engine login on the Engines page: the engine, the profile or account it runs as, the host it
 * is signed in on, its state and, only when the engine itself states one, when it ends. Mirrors the
 * gateway's `logins` list; it carries no credential material.
 */
export interface EngineLogin {
  /** Stable identity: `claude`, `claude:<profile>`, `codex`, `opencode/<provider>`, `…@<destination>` on a remote host. */
  key: string
  engine: string
  account: string
  host: string
  location: "local" | "remote"
  auth: "oauth" | "api-key" | "env" | "unknown"
  state: EngineLoginState
  /** ISO. Present only when the engine states the end of the login: never estimated. */
  expiresAt?: string
  /** ISO. When the gateway last read it. */
  checkedAt: string
  /** Why this row is not current, when it is not. */
  outOfDate?: string
  detail: string
  /** How to renew it, phrased for the host it runs on. */
  renew: string
  /** The sessions its sign-out stopped, the longest waiting first. Absent when there are none. */
  stopped?: StoppedSession[]
  /** Its sign-out also stopped sessions on a private board this reader is not on. */
  stoppedHidden?: true
  /** The retry asked of it, while it runs and for an hour after. */
  retry?: LoginRetry
}

/** A session that failed because its login was signed out, and is still owed an answer. */
export interface StoppedSession {
  id: string
  title: string
  employee?: string
  /** ISO. */
  stoppedAt: string
}

export type LoginRetryOutcome = "restarted" | "signed-out" | "refused" | "unreachable" | "unproven" | "signed-in" | "unreadable" | "failed"

/** One "I've logged in, try again": the login is read, one session goes first, and the rest follow once it is answered. */
export interface LoginRetry {
  phase: "reading" | "proving" | "restarting" | "done"
  startedAt: string
  finishedAt?: string
  /** Set when done. */
  outcome?: LoginRetryOutcome
  /** The session that went first, or the one that ended the run. */
  proof?: StoppedSession
  restarted: StoppedSession[]
  skipped: Array<StoppedSession & { reason: string }>
  /** It also went to sessions on a private board this reader is not on, which nothing here names. */
  hidden?: true
}

export interface EngineLimitsResponse {
  generatedAt: string
  default: string
  engines: Record<string, EngineLimitEngineSnapshot>
  /** Absent when every engine has one account. Only engines with more than one appear,
   *  the default account first (its windows equal `engines[engine]`). */
  accounts?: Record<string, EngineLimitAccountSnapshot[]>
  /** Every configured engine's logins, local and remote, with their state. */
  logins?: EngineLogin[]
  /** The gateway is reading in the background; ask again for the result. */
  refreshing?: true
  /** Hosts whose logins have not been read yet. */
  loginsPending?: string[]
}
