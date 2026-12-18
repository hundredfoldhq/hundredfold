import type { Employee, EngineLimitBucket, EngineLimitEngineSnapshot, HundredfoldConfig, ProviderUsage } from "./types.js";
import { goKeyFor, declaredGoProviders, isGoProvider, type GoKeyDeps } from "./opencode-go-key.js";
import { readGoUsage, unavailableUsage, type ReadGoUsageOptions } from "./opencode-go-usage.js";
import { declaredOpenrouterProviders, isOpenrouterProvider, openrouterKeyFor } from "./openrouter-key.js";
import { OPENROUTER_PROVIDER, readOpenrouterUsage, unavailableOpenrouterUsage, type ReadOpenrouterUsageOptions } from "./openrouter-usage.js";
import { meteredLimitFor, OPENCODE_UNMETERED_FALLBACK_REASON, OPENCODE_UNMETERED_REASON } from "./engine-limits-opencode.js";
import { rosterEmployees } from "./engine-limits-accounts.js";

/**
 * The provider's own usage, attached to the opencode limits: which OpenCode Go and OpenRouter providers to ask about,
 * what the reading adds (dollar figures from a configured allowance) and how it reaches engine health.
 *
 * hundredfold's turn ledger prices what hundredfold ran; the provider's reading is what the plan has really spent,
 * hand-run opencode included. They are never added together: where the provider answered, its windows stand for
 * the provider and its ledger buckets stay out of the health write (providerHealthBuckets); where it did not, the
 * ledger carries on exactly as before and the card says the reading is unavailable.
 */

export interface GoUsageDeps extends ReadGoUsageOptions, GoKeyDeps {
  employees?: Iterable<Employee>;
  /** The engine's default model, which names the built-in provider a session with no pin runs on. */
  defaultModel?: string;
}

function providerOf(model: string | undefined | null): string | undefined {
  const slash = model === undefined || model === null ? -1 : model.indexOf("/");
  return model !== undefined && model !== null && slash > 0 ? model.slice(0, slash) : undefined;
}

/** The providers a default model, the configured model or an opencode employee's own model runs on, for which `wanted` holds. */
function modelProviders(config: HundredfoldConfig, deps: Pick<GoUsageDeps, "employees" | "defaultModel">, wanted: (provider: string) => boolean): string[] {
  const models = [deps.defaultModel, config.engines.opencode?.model];
  for (const employee of deps.employees ?? rosterEmployees()) {
    if ((employee.engine ?? config.engines.default) === "opencode") models.push(employee.model);
  }
  return models.flatMap((model) => providerOf(model) ?? []).filter(wanted);
}

/** The Go providers worth asking about: every declared account's, and the built-in one when the default model or an opencode employee runs on it. */
export function goProvidersInUse(config: HundredfoldConfig, deps: Pick<GoUsageDeps, "employees" | "defaultModel"> = {}): string[] {
  const providers = new Set([...declaredGoProviders(config), ...modelProviders(config, deps, (provider) => isGoProvider(config, provider))]);
  return [...providers].sort();
}

/** The OpenRouter providers worth asking about, by the same rule: every declared account's, and the built-in one when a model runs on it. */
export function openrouterProvidersInUse(config: HundredfoldConfig, deps: Pick<GoUsageDeps, "employees" | "defaultModel"> = {}): string[] {
  const providers = new Set([...declaredOpenrouterProviders(config), ...modelProviders(config, deps, (provider) => isOpenrouterProvider(config, provider))]);
  return [...providers].sort();
}

/** Dollar figures for the monthly window, from the allowance configured for the provider (the provider reports only percentages). */
function withDollars(config: HundredfoldConfig, provider: string, usage: ProviderUsage): ProviderUsage {
  const monthly = usage.windows?.find((window) => window.name === "30d");
  const limit = meteredLimitFor(config, `${provider}/*`);
  if (limit === undefined || monthly?.usedPercent === undefined) return usage;
  const consumed = Math.round((monthly.usedPercent / 100) * limit * 100) / 100;
  return { ...usage, monthlyLimitUsd: limit, consumedUsd: consumed, remainingUsd: Math.round((limit - consumed) * 100) / 100 };
}

/** One reading per Go provider in use, keyed by provider id. Reads concurrently; never throws. */
export async function collectGoUsage(config: HundredfoldConfig, deps: GoUsageDeps = {}): Promise<Map<string, ProviderUsage>> {
  const providers = goProvidersInUse(config, deps);
  const readings = await Promise.all(providers.map(async (provider): Promise<[string, ProviderUsage]> => {
    const key = goKeyFor(config, provider, deps);
    const usage = key === undefined ? unavailableUsage("no-key", deps.now) : await readGoUsage(key, deps);
    return [provider, { ...withDollars(config, provider, usage), provider }];
  }));
  return new Map(readings);
}

export interface OpenrouterUsageDeps extends ReadOpenrouterUsageOptions, GoKeyDeps {
  employees?: Iterable<Employee>;
  defaultModel?: string;
}

/** One reading per OpenRouter provider in use, keyed by provider id. Reads concurrently; never throws. */
export async function collectOpenrouterUsage(config: HundredfoldConfig, deps: OpenrouterUsageDeps = {}): Promise<Map<string, ProviderUsage>> {
  const providers = openrouterProvidersInUse(config, deps);
  const readings = await Promise.all(providers.map(async (provider): Promise<[string, ProviderUsage]> => {
    const key = openrouterKeyFor(config, provider, deps);
    const usage = key === undefined ? unavailableOpenrouterUsage("no-key", deps.now) : await readOpenrouterUsage(key, deps);
    return [provider, { ...usage, provider }];
  }));
  return new Map(readings);
}

/** The engine's not-metered note, reworded for a provider that has a usage endpoint (the generic one says there is none). */
function reasonFields(reason: string | undefined): { unsupportedReason?: string } {
  if (reason === undefined) return {};
  return { unsupportedReason: reason === OPENCODE_UNMETERED_REASON ? OPENCODE_UNMETERED_FALLBACK_REASON : reason };
}

/**
 * The reading the engine's own card carries: the default provider's, when no declared account covers it; failing that
 * OpenRouter's, when a model other than the default (an employee's) runs on the built-in provider and no account covers
 * it. `providerUsage` is one field, so the default provider's reading takes it where both exist.
 */
function engineReading(snap: EngineLimitEngineSnapshot, config: HundredfoldConfig, usage: ReadonlyMap<string, ProviderUsage>): ProviderUsage | undefined {
  const declared = new Set([...declaredGoProviders(config), ...declaredOpenrouterProviders(config)]);
  const provider = providerOf(config.engines.opencode?.model ?? snap.defaultModel);
  const own = provider === undefined || declared.has(provider) ? undefined : usage.get(provider);
  return own ?? (declared.has(OPENROUTER_PROVIDER) ? undefined : usage.get(OPENROUTER_PROVIDER));
}

/**
 * The engine snapshot with the provider's reading on it, when the engine's own default provider has one that no
 * declared account covers (an account's card carries its own), or else an OpenRouter reading no account covers.
 * A reading that arrived turns an engine that had nothing to meter into a snapshot; one that did not leaves every
 * other field as it was.
 */
export function withEngineUsage(
  snap: EngineLimitEngineSnapshot,
  config: HundredfoldConfig,
  usage: ReadonlyMap<string, ProviderUsage>,
): EngineLimitEngineSnapshot {
  const reading = engineReading(snap, config, usage);
  if (reading === undefined) return snap;
  const { unsupportedReason, ...rest } = snap;
  if (reading.status === "ok" && snap.available) return { ...rest, status: "snapshot", providerUsage: reading };
  // "No quota endpoint" is untrue of a provider that has one; the reading says why it could not be had.
  return { ...rest, ...reasonFields(unsupportedReason), providerUsage: reading };
}

/** The window a provider reading puts into health: spent when the provider says rate-limited, whatever its rounded percentage. */
function healthBucket(provider: string, usage: ProviderUsage): EngineLimitBucket {
  return {
    id: `${provider}/*`,
    name: `${provider}/*`,
    windows: (usage.windows ?? []).map((window) => ({ ...window, usedPercent: window.limited ? 100 : window.usedPercent })),
  };
}

/**
 * The buckets the health meter reads: the ledger's, minus the providers the provider itself answered for, plus one
 * bucket of its own windows for each of them. A provider whose reading is unavailable keeps its ledger buckets.
 */
export function providerHealthBuckets(
  buckets: readonly EngineLimitBucket[] | undefined,
  usage: ReadonlyMap<string, ProviderUsage>,
): EngineLimitBucket[] {
  // A reading with no window (OpenRouter's, in dollars) has no meter to put into health: its ledger buckets stay.
  const answered = [...usage].filter(([, reading]) => reading.status === "ok" && (reading.windows?.length ?? 0) > 0);
  const covered = new Set(answered.map(([provider]) => provider));
  const kept = (buckets ?? []).filter((bucket) => !covered.has(bucket.id.split("/")[0] ?? ""));
  return [...kept, ...answered.map(([provider, reading]) => healthBucket(provider, reading))];
}

