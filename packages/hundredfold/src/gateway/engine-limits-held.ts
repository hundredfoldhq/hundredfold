import { UNREACHABLE, type EngineLogin } from "../shared/engine-logins.js";
import type { EngineLimitEngineSnapshot, ProviderUsage } from "../shared/types.js";

/**
 * What survives a worse read. A CLI that timed out or a host that went quiet
 * still answers with something, and that something must not replace figures
 * already held: the held ones stay, with their own age and a fixed note saying
 * why they are not newer. A refusal is different: a provider that rejects the
 * key has answered, and that is shown. Fixed copy only, never a collector's
 * error text.
 */

export const NO_FIGURES = "The latest read returned no usage figures.";
export const OLDER_READING = "The latest read only found an older reading.";
export const READ_FAILED = "The latest read failed.";
export const SLOW_ENGINE = "Still reading: the engine is slow to answer.";
export const SLOW_HOST = "Still reading: the host is slow to answer.";
export const HOST_SILENT = "The host did not answer; this is its last reading.";
export const USAGE_UNANSWERED = "The provider did not answer the latest usage read.";

function hasFigures(snap: EngineLimitEngineSnapshot): boolean {
  if (snap.windows?.some((window) => window.usedPercent !== undefined)) return true;
  if (snap.providerUsage?.status === "ok") return true;
  return snap.buckets?.some((bucket) => bucket.primary !== undefined || (bucket.windows?.length ?? 0) > 0) ?? false;
}

/** The engine is gone or has nothing to meter any more: that is news, not a failed read. */
function isDefinitive(snap: EngineLimitEngineSnapshot): boolean {
  return snap.status === "unavailable" || (snap.status === "unsupported" && !snap.providerUsage);
}

function isOlder(next: EngineLimitEngineSnapshot, prev: EngineLimitEngineSnapshot): boolean {
  return Date.parse(next.refreshedAt ?? "") < Date.parse(prev.refreshedAt ?? "");
}

/** The provider could not be asked or did not say, as against refusing the key. */
const UNANSWERED: ReadonlySet<string> = new Set(["timeout", "network", "rate-limited", "http-error"]);

const unanswered = (usage: ProviderUsage): boolean => UNANSWERED.has(usage.unavailable?.code ?? "");

/** A reading whose provider was not heard from: that provider's last figures stay, beside whatever else is new. */
function keepProviderReading(prev: EngineLimitEngineSnapshot, next: EngineLimitEngineSnapshot, reading: ProviderUsage): EngineLimitEngineSnapshot {
  const last = prev.providerUsage;
  if (last?.status !== "ok" || last.provider !== reading.provider) return hasFigures(next) ? next : { ...prev, outOfDate: NO_FIGURES };
  return { ...(hasFigures(next) ? { ...next, providerUsage: last } : prev), outOfDate: USAGE_UNANSWERED };
}

export function keepSnapshot(prev: EngineLimitEngineSnapshot | undefined, next: EngineLimitEngineSnapshot): EngineLimitEngineSnapshot {
  if (!prev || !hasFigures(prev) || isDefinitive(next)) return next;
  const reading = next.providerUsage;
  if (reading?.status === "unavailable") return unanswered(reading) ? keepProviderReading(prev, next, reading) : next;
  if (!hasFigures(next)) return { ...prev, outOfDate: NO_FIGURES };
  return isOlder(next, prev) ? { ...prev, outOfDate: OLDER_READING } : next;
}

export interface HeldUsage {
  usage: Map<string, ProviderUsage>;
  /** Providers whose figures are from an earlier read than the latest. */
  held: Set<string>;
}

/** A provider that did not answer keeps its last answered reading; a refusal or a missing key is shown as it is. */
export function keepUsage(prev: HeldUsage | undefined, next: Map<string, ProviderUsage>): HeldUsage {
  const usage = new Map(next);
  const held = new Set<string>();
  for (const [provider, reading] of next) {
    const last = prev?.usage.get(provider);
    if (last?.status !== "ok" || !unanswered(reading)) continue;
    usage.set(provider, last);
    held.add(provider);
  }
  return { usage, held };
}

/**
 * One remote host's login rows. A host that did not answer says nothing about
 * its logins, so the rows last read from it stay.
 */
export function keepHostLogins(prev: EngineLogin[] | undefined, next: EngineLogin[]): EngineLogin[] {
  const silent = next.some((login) => login.detail === UNREACHABLE);
  if (!silent || !prev || prev.some((login) => login.detail === UNREACHABLE && !login.outOfDate)) return next;
  return prev.map((login) => ({ ...login, outOfDate: HOST_SILENT }));
}
