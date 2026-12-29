import type { FallbackLinkHealth, FallbackSkipReason } from "@hundredfold/fallback-chain-wire"
import { localDay, localTime } from "@/lib/local-time"

/* How a chain's facts read, in one place so the diagram, the hop card and the
 * editor say the same thing. */

/** Why a link is passed over, as a sentence. */
export const SKIP_REASON_TEXT: Record<FallbackSkipReason, string> = {
  tried: "Already tried in this run",
  "not-installed": "This engine is not installed",
  scoped: "A department-scoped session runs only on Claude accounts and opencode (in server mode, not on a Windows gateway)",
  remote: "Cannot run on the session's host",
  exhausted: "At its limit; tried only when nothing else is left",
  "signed-out": "Its provider rejected the key; skipped until the key changes",
  "model-not-served": "This engine does not serve that model",
  "profile-unknown": "No declared account has that name",
}

/** A skip as a sentence, with the gateway's detail (which host lacks the engine) when it gave one. */
export function skipText(reason: FallbackSkipReason, detail?: string): string {
  const text = SKIP_REASON_TEXT[reason] ?? reason
  return detail ? `${text}: ${detail}` : text
}

/** Why a target health has ruled out is not available, or null when it is. Only a spent allowance has a reset worth
 *  giving: a rejected key and a model the account lacks wait for a person, not a clock. */
export function healthText(health: FallbackLinkHealth | undefined): string | null {
  if (health?.state !== "exhausted") return null
  if (health.failureClass === "auth") return SKIP_REASON_TEXT["signed-out"]
  if (health.failureClass === "model-access") return "This model is not enabled for the account"
  const reset = formatReset(health.until)
  return reset ? `At its limit, resets ${reset}` : "At its limit"
}

/** A reset as a time of day when it is today, else with its date. Null when the
 *  value is absent or not a date: a misparsed record reads as "no time", never as
 *  "Invalid Date". `locale` is for tests, as in local-time. */
export function formatReset(until: string | undefined, now: number = Date.now(), locale?: string): string | null {
  if (!until) return null
  const at = new Date(until)
  if (Number.isNaN(at.getTime())) return null
  const time = localTime(at, locale)
  const sameDay = new Date(now).toDateString() === at.toDateString()
  return sameDay ? time : `${localDay(at, locale)} ${time}`
}

/** "62% used" for a reading with one, else null. */
export function formatUsed(percent: number | undefined): string | null {
  return typeof percent === "number" && Number.isFinite(percent) ? `${Math.round(percent)}% used` : null
}
