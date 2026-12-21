import { del, get, put } from "./api"

/**
 * The temporary account boost (Settings > Engines): `GET|PUT|DELETE /api/engine-limits/boost`. A leaf beside `api.ts`, which sits over
 * its size budget. Mirrors the gateway's `AccountBoostView`.
 */

/** An account a boost can name, as it stands now. */
export interface BoostAccount {
  /** The account key: `claude` or `claude:<8hex>`. */
  account: string
  /** `claude` for the default login, else the declared account's name. */
  label: string
  /** `unknown`: no usage reading; `exhausted`: at its limit. */
  state: "fresh" | "stale" | "unknown" | "exhausted"
  headroomPercent?: number
  /** The usage window that limits it, and when it resets: the boost's default end. */
  window?: string
  usedPercent?: number
  resetsAt?: string
}

/** The boost that is on. `paused`: its account is at its limit, so new sessions route as normal until it is back. */
export interface ActiveBoost {
  account: string
  label: string
  startedAt: string
  endsAt: string
  endsAtSource: "reset" | "custom"
  window?: string
  status: "on" | "paused"
  pausedBecause?: "limit" | "undeclared"
}

export interface AccountBoostResponse {
  boost: ActiveBoost | null
  accounts: BoostAccount[]
}

export const fetchAccountBoost = () => get<AccountBoostResponse>("/api/engine-limits/boost")

/** Boosts `account` until `endsAt` (ISO), or until the reset of its tightest usage window when none is given. */
export const startAccountBoost = (account: string, endsAt?: string) =>
  put<AccountBoostResponse>("/api/engine-limits/boost", { account, ...(endsAt ? { endsAt } : {}) })

export const stopAccountBoost = () => del<AccountBoostResponse>("/api/engine-limits/boost")
