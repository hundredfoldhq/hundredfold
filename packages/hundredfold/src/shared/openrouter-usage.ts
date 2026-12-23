import { createHash } from "node:crypto";
import type { ProviderCredit, ProviderUsage, ProviderUsageReasonCode } from "./types.js";
import { isRecord, num } from "./engine-limits-util.js";

/**
 * OpenRouter's own spend reading: what the credential has spent and what credit is left, in dollars (OpenRouter
 * reports money, not percentages of a plan). Two documented endpoints, both `GET` with the key as a bearer token:
 *
 *   /api/v1/key      { "data": { "usage": 18.48, "limit": null | 25, "limit_remaining": null | 6.5, ... } }
 *                    what this key has spent, and the spending limit set on the key, if any
 *   /api/v1/credits  { "data": { "total_credits": 30, "total_usage": 28.89 } }
 *                    what the account bought and has used
 *
 * The key read is the reading: without it there is nothing to show. The credits read adds the account's balance
 * and may be refused for a key that is not allowed it; its absence leaves the key's own figures standing.
 *
 * As with OpenCode Go's reading (opencode-go-usage.ts), nothing here reports a number the provider did not give:
 * a reading that cannot be had is an `unavailable` result with fixed copy, never a spend of $0. The key lives
 * only in the request header; results, errors and the cache carry a one-way tag of it at most. The response
 * carries the key's label (a masked copy of the key) and the owner's ids: none of them is read out.
 */

export const OPENROUTER_API_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_USAGE_SOURCE = "OpenRouter usage API";
/** The provider id the usage endpoints answer for; an account whose `base` is this one signs in with an OpenRouter key too. */
export const OPENROUTER_PROVIDER = "openrouter";

const USER_AGENT = "hundredfold-gateway (limits)";
const REQUEST_TIMEOUT_MS = 5_000;
/** How long a reading is reused: a page load after a turn sees fresh numbers, a burst of loads is one request pair. */
export const OPENROUTER_USAGE_TTL_MS = 60_000;
/** How long a failure is reused: a dead key is not worth a request per page load. */
export const OPENROUTER_USAGE_FAILURE_TTL_MS = 30_000;
/** Entries older than this are dropped when another is stored. */
const PRUNE_AFTER_MS = 10 * 60_000;

const REASON_MESSAGES: Partial<Record<ProviderUsageReasonCode, string>> = {
  "no-key": "No OpenRouter key is available to read usage with.",
  unauthorized: "OpenRouter rejected the key (401). Replace it and usage will show again.",
  forbidden: "OpenRouter refused the request (403): the key is not allowed to read its usage.",
  "rate-limited": "OpenRouter is rate limiting usage requests (429); it will be asked again shortly.",
  "http-error": "OpenRouter's usage endpoint answered with an error.",
  network: "OpenRouter's usage endpoint could not be reached.",
  timeout: "OpenRouter's usage endpoint did not answer in time.",
  "bad-response": "OpenRouter's usage endpoint answered in a shape this version does not understand.",
};

/** The `unavailable` reading for `code`, in fixed words. */
export function unavailableOpenrouterUsage(code: ProviderUsageReasonCode, now: Date = new Date()): ProviderUsage {
  return {
    source: OPENROUTER_USAGE_SOURCE,
    status: "unavailable",
    fetchedAt: now.toISOString(),
    unavailable: { code, message: REASON_MESSAGES[code] ?? REASON_MESSAGES["http-error"]! },
  };
}

function data(body: unknown): Record<string, unknown> | undefined {
  return isRecord(body) && isRecord(body.data) ? body.data : undefined;
}

/** A dollar amount the provider gave, rounded to the cent's thousandth; a negative or absent one is not a reading. */
function usd(value: unknown): number | undefined {
  const n = num(value);
  return n === undefined || n < 0 ? undefined : Math.round(n * 1000) / 1000;
}

/** What `/key` says: the key's spend, and its own limit when it has one. Undefined when the spend is not there to read. */
export function parseKey(body: unknown): Pick<ProviderCredit, "keyUsedUsd" | "keyLimitUsd" | "keyRemainingUsd"> | undefined {
  const fields = data(body);
  const used = usd(fields?.usage);
  if (fields === undefined || used === undefined) return undefined;
  const limit = usd(fields.limit);
  const remaining = usd(fields.limit_remaining);
  return {
    keyUsedUsd: used,
    ...(limit === undefined ? {} : { keyLimitUsd: limit }),
    ...(limit === undefined || remaining === undefined ? {} : { keyRemainingUsd: remaining }),
  };
}

/** What `/credits` says: the account's credits bought and used, and what is left. */
export function parseCredits(body: unknown): Pick<ProviderCredit, "totalUsd" | "usedUsd" | "remainingUsd"> | undefined {
  const fields = data(body);
  const total = usd(fields?.total_credits);
  const used = usd(fields?.total_usage);
  if (total === undefined || used === undefined) return undefined;
  return { totalUsd: total, usedUsd: used, remainingUsd: Math.max(0, Math.round((total - used) * 1000) / 1000) };
}

export interface FetchOpenrouterUsageOptions {
  fetchImpl?: typeof fetch;
  /** The API root; default OpenRouter's. */
  url?: string;
  timeoutMs?: number;
  now?: Date;
}

function reasonForStatus(status: number): ProviderUsageReasonCode {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 429) return "rate-limited";
  return "http-error";
}

type Answer = { ok: true; body: unknown } | { ok: false; code: ProviderUsageReasonCode };

/** One GET: a thrown failure or a refusal becomes the reason code it means. */
async function get(path: string, key: string, options: FetchOpenrouterUsageOptions): Promise<Answer> {
  let res: Response;
  try {
    res = await (options.fetchImpl ?? fetch)(`${options.url ?? OPENROUTER_API_URL}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": USER_AGENT },
      // A redirect would carry the request somewhere the key was never meant to go.
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, code: timedOut ? "timeout" : "network" };
  }
  if (!res.ok) return { ok: false, code: reasonForStatus(res.status) };
  try {
    return { ok: true, body: await res.json() };
  } catch {
    return { ok: false, code: "bad-response" };
  }
}

/** One uncached read with `key`. Never throws, and never carries the key out. */
export async function fetchOpenrouterUsage(key: string, options: FetchOpenrouterUsageOptions = {}): Promise<ProviderUsage> {
  const now = options.now ?? new Date();
  const [keyAnswer, creditsAnswer] = await Promise.all([get("/key", key, options), get("/credits", key, options)]);
  if (!keyAnswer.ok) return unavailableOpenrouterUsage(keyAnswer.code, now);
  const spend = parseKey(keyAnswer.body);
  if (spend === undefined) return unavailableOpenrouterUsage("bad-response", now);
  const balance = creditsAnswer.ok ? parseCredits(creditsAnswer.body) : undefined;
  return {
    source: OPENROUTER_USAGE_SOURCE,
    status: "ok",
    fetchedAt: now.toISOString(),
    // OpenRouter meters money, so there is no window to report.
    windows: [],
    credit: { ...spend, ...balance },
  };
}

interface CacheEntry {
  at: number;
  ttl: number;
  usage: ProviderUsage;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<ProviderUsage>>();

/** A one-way tag of a key: it tells one credential's cached reading from another's and is not enough to use. */
function keyTag(key: string): string {
  return createHash("sha256").update(`openrouter-usage\0${key}`).digest("hex").slice(0, 16);
}

function prune(nowMs: number): void {
  for (const [tag, entry] of cache) if (nowMs - entry.at > PRUNE_AFTER_MS) cache.delete(tag);
}

export interface ReadOpenrouterUsageOptions extends FetchOpenrouterUsageOptions {
  /** Skip the cached reading (a deliberate refresh). */
  fresh?: boolean;
  nowMs?: () => number;
}

/** The usage reading for `key`, from the short cache when it has one; concurrent reads of one key share one request pair. */
export async function readOpenrouterUsage(key: string, options: ReadOpenrouterUsageOptions = {}): Promise<ProviderUsage> {
  const tag = keyTag(key);
  const nowMs = (options.nowMs ?? Date.now)();
  const cached = cache.get(tag);
  if (!options.fresh && cached && nowMs - cached.at < cached.ttl) return cached.usage;
  const pending = inflight.get(tag);
  if (pending) return pending;
  const request = fetchOpenrouterUsage(key, { ...options, now: new Date(nowMs) })
    .then((usage) => {
      prune(nowMs);
      cache.set(tag, { at: nowMs, ttl: usage.status === "ok" ? OPENROUTER_USAGE_TTL_MS : OPENROUTER_USAGE_FAILURE_TTL_MS, usage });
      return usage;
    })
    .finally(() => { inflight.delete(tag); });
  inflight.set(tag, request);
  return request;
}

/** Test seam. */
export function forgetOpenrouterUsageCacheForTest(): void {
  cache.clear();
  inflight.clear();
}
