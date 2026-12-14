import type { HundredfoldConfig } from "./types.js";

/**
 * `engines.<claude|opencode>.autoCompact`: the policy that decides
 * when a long session is compacted before its next turn — because its context
 * has passed a budget, or because its cache has gone cold. The
 * decision itself lives in `sessions/auto-compaction.ts`; this is the config
 * half — defaults, resolution and validation — kept free of the session
 * registry so the config loader can use it.
 */

/**
 * The config block. A turn on a session whose context has reached
 * `maxContextTokens` runs the engine's own compaction first, warm or cold.
 * claude has a budget of 400000 unless the block says `enabled: false`;
 * opencode has none by default, and one it is given takes `enabled: true`.
 *
 * The cold-cache trigger compacts a session whose last-turn context is at least
 * `minContextTokens` (100000) and whose engine has been idle at least
 * `cacheWindowSeconds` (3600 for claude, 300 for opencode). It is on by default
 * for claude and on for any engine given `enabled: true`; `enabled: false` turns
 * off both triggers, and opencode has neither until `enabled: true`.
 */
export interface AutoCompactConfig {
  enabled?: boolean;
  cacheWindowSeconds?: number;
  minContextTokens?: number;
  maxContextTokens?: number;
}

/** Engines `engines.<name>.autoCompact` may be set on. */
export const AUTO_COMPACT_ENGINES = ["claude", "opencode"] as const;
type AutoCompactEngine = (typeof AUTO_COMPACT_ENGINES)[number];

export interface AutoCompactPolicy {
  /** Whether a long session with a cold cache is compacted before its turn. */
  coldTrigger: boolean;
  /** How long after the engine's last activity its prompt cache is assumed cold. */
  cacheWindowSeconds: number;
  /** Below this context size a session is not worth compacting. */
  minContextTokens: number;
  /**
   * The context budget in force: at or above it a session is compacted before
   * its next turn whether its cache is warm or cold. Undefined leaves a
   * warm session to the engine's own compaction, which waits for the model's
   * context ceiling (opencode's ignores its `compaction.reserved` unless the
   * provider declares `limit.input`, so Hundredfold cannot lower it by config).
   */
  maxContextTokens?: number;
}

/**
 * Defaults. claude's budget is Claude Code's own auto-compact window on a 1M
 * model, which Hundredfold raises to the full 1M so that the compaction runs
 * between turns rather than inside one. Claude Code writes its prompt cache on the 1-hour tier for a
 * subscription login; set 300 where it uses the 5-minute tier (an API key).
 * opencode's provider decides its own; 5 minutes is the conservative guess.
 * 100k tokens is where a cold resume starts to cost real money on Opus.
 */
export const AUTO_COMPACT_DEFAULTS: Record<AutoCompactEngine, AutoCompactPolicy> = {
  claude: { coldTrigger: true, cacheWindowSeconds: 3600, minContextTokens: 100_000, maxContextTokens: 400_000 },
  opencode: { coldTrigger: false, cacheWindowSeconds: 300, minContextTokens: 100_000 },
};

/** Whether either trigger can fire. */
export function autoCompactActive(policy: AutoCompactPolicy): boolean {
  return policy.coldTrigger || policy.maxContextTokens !== undefined;
}

/**
 * Where a session's budget hold lives in its `transportMeta` (see
 * `sessions/auto-compaction.ts`). Named here, free of the registry, so the
 * registry can drop it when it copies a session.
 */
export const AUTO_COMPACT_BUDGET_HOLD_KEY = "autoCompactBudgetHold";

const MIN_CACHE_WINDOW_SECONDS = 1;
const MIN_CONTEXT_TOKENS = 1_000;

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAutoCompactEngine(engine: string): engine is AutoCompactEngine {
  return (AUTO_COMPACT_ENGINES as readonly string[]).includes(engine);
}

/** A configured number raised to its floor, or undefined when it is not one. */
function atLeast(value: unknown, minimum: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(minimum, value) : undefined;
}

/**
 * Which triggers are on. An engine's default triggers stand until `enabled: false`;
 * an engine whose defaults are off takes its triggers (and a budget) only with
 * `enabled: true`. Anything but a literal boolean reads as unset.
 */
function triggersOn(enabled: unknown, defaults: AutoCompactPolicy): { coldTrigger: boolean; budgeted: boolean } {
  if (enabled === true) return { coldTrigger: true, budgeted: true };
  if (enabled === false) return { coldTrigger: false, budgeted: false };
  return { coldTrigger: defaults.coldTrigger, budgeted: defaults.maxContextTokens !== undefined };
}

/** The policy in force for an engine, defaults filled in. Undefined for an
 *  engine that cannot compact at all. */
export function resolveAutoCompactPolicy(config: Pick<HundredfoldConfig, "engines">, engine: string): AutoCompactPolicy | undefined {
  if (!isAutoCompactEngine(engine)) return undefined;
  const engineConfig = (config.engines as unknown as Record<string, unknown>)[engine];
  const raw = isMapping(engineConfig) && isMapping(engineConfig.autoCompact) ? engineConfig.autoCompact : {};
  const defaults = AUTO_COMPACT_DEFAULTS[engine];
  const { coldTrigger, budgeted } = triggersOn(raw.enabled, defaults);
  const budget = budgeted ? atLeast(raw.maxContextTokens, MIN_CONTEXT_TOKENS) ?? defaults.maxContextTokens : undefined;
  return {
    coldTrigger,
    cacheWindowSeconds: atLeast(raw.cacheWindowSeconds, MIN_CACHE_WINDOW_SECONDS) ?? defaults.cacheWindowSeconds,
    minContextTokens: atLeast(raw.minContextTokens, MIN_CONTEXT_TOKENS) ?? defaults.minContextTokens,
    ...(budget !== undefined ? { maxContextTokens: budget } : {}),
  };
}

function positiveNumberProblem(path: string, value: unknown, minimum: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum) {
    return `${path} must be a number of at least ${minimum} (got ${JSON.stringify(value)})`;
  }
  return undefined;
}

/**
 * Shape-check every `engines.<name>.autoCompact`. A typo here would otherwise
 * read as "disabled" or "default" without a word, and the only symptom would be
 * a bill — so a quoted number, a negative window or the block on an engine
 * that cannot compact is caught at the same boundary as any other config error.
 */
export function autoCompactProblems(engines: Record<string, unknown>): string[] {
  return Object.entries(engines).flatMap(([engine, engineConfig]) =>
    isMapping(engineConfig) && engineConfig.autoCompact !== undefined
      ? engineAutoCompactProblems(engine, engineConfig.autoCompact)
      : []);
}

const KNOWN_SETTINGS = new Set(["enabled", "cacheWindowSeconds", "minContextTokens", "maxContextTokens"]);

function engineAutoCompactProblems(engine: string, block: unknown): string[] {
  const path = `engines.${engine}.autoCompact`;
  if (!isAutoCompactEngine(engine)) {
    return [`${path} is not supported: only ${AUTO_COMPACT_ENGINES.join(" and ")} can compact a session`];
  }
  if (!isMapping(block)) return [`${path} must be a mapping`];
  const problems = [
    block.enabled !== undefined && typeof block.enabled !== "boolean"
      ? `${path}.enabled must be a boolean (got ${JSON.stringify(block.enabled)})`
      : undefined,
    positiveNumberProblem(`${path}.cacheWindowSeconds`, block.cacheWindowSeconds, MIN_CACHE_WINDOW_SECONDS),
    positiveNumberProblem(`${path}.minContextTokens`, block.minContextTokens, MIN_CONTEXT_TOKENS),
    positiveNumberProblem(`${path}.maxContextTokens`, block.maxContextTokens, MIN_CONTEXT_TOKENS),
    ...Object.keys(block)
      .filter((key) => !KNOWN_SETTINGS.has(key))
      .map((key) => `${path}.${key} is not a known setting (${[...KNOWN_SETTINGS].join(", ")})`),
  ];
  return problems.filter((problem): problem is string => problem !== undefined);
}
