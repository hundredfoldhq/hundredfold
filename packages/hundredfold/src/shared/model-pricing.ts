import { logger } from "./logger.js";

export interface ModelPrice {
  input: number;
  cachedInput: number;
  cacheWrite?: number;
  /** A cache write kept for an hour, where the provider charges it apart from a short-lived one. */
  cacheWrite1h?: number;
  output: number;
  /** The prices of a request whose whole prompt, cached tokens included, is longer than `aboveTokens`. */
  longPrompt?: ModelPrice & { aboveTokens: number };
}

/** Tokens to price. A model with a `longPrompt` price is priced per request, so its usage must be one request's. */
export interface ModelUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  cacheWrite1hInputTokens?: number;
  outputTokens?: number;
}

/** A Claude model's prices. Cache writes are the provider's fixed multiples of the input price: 1.25x for
 *  five minutes, 2x for an hour. Cache reads have no common multiple, so each model states its own. */
function claudePrice(input: number, cachedInput: number, output: number): ModelPrice {
  return { input, cachedInput, cacheWrite: input * 1.25, cacheWrite1h: input * 2, output };
}

// USD per million tokens, verified 2026-12-22 against the providers' pricing pages:
// https://platform.claude.com/docs/en/about-claude/pricing
// https://developers.openai.com/api/docs/pricing (standard tier; gpt-5, gpt-5-codex and
// gpt-5.2-codex are no longer listed there and keep the price last seen on 2026-07-30)
const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-fable-5-2": claudePrice(8, 0.2, 40),
  "claude-fable-5-1": claudePrice(10, 0.25, 50),
  "claude-fable-5": claudePrice(10, 1, 50),
  "claude-opus-5-6": claudePrice(4, 0.2, 20),
  "claude-opus-5-5": claudePrice(4, 0.2, 20),
  "claude-opus-5": claudePrice(5, 0.5, 25),
  "claude-opus-4-8": claudePrice(5, 0.5, 25),
  "claude-opus-4-7": claudePrice(5, 0.5, 25),
  "claude-opus-4-6": claudePrice(5, 0.5, 25),
  "claude-opus-4-5": claudePrice(5, 0.5, 25),
  "claude-sonnet-5-6": claudePrice(2, 0.1, 10),
  "claude-sonnet-5-5": claudePrice(2, 0.1, 10),
  "claude-sonnet-5": claudePrice(2, 0.2, 10),
  "claude-sonnet-4-6": claudePrice(3, 0.3, 15),
  "claude-sonnet-4-5": claudePrice(3, 0.3, 15),
  "claude-haiku-5-5": { ...claudePrice(0.1, 0.01, 0.5), longPrompt: { aboveTokens: 100_000, ...claudePrice(0.5, 0.05, 2.5) } },
  "claude-haiku-4-5": claudePrice(1, 0.1, 5),
  "gpt-6.3-astra": { input: 8, cachedInput: 0.4, cacheWrite: 10, output: 40 },
  "gpt-6.2-astra": { input: 8, cachedInput: 0.4, cacheWrite: 10, output: 40 },
  "gpt-6-astra": { input: 10, cachedInput: 1, cacheWrite: 12.5, output: 50 },
  "gpt-6.2-sol": { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
  "gpt-6.1-sol": { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
  "gpt-6-sol": { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10 },
  "gpt-6.1-terra": { input: 1, cachedInput: 0.05, cacheWrite: 1.25, output: 5 },
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
  "gpt-5": { input: 1.25, cachedInput: 0.125, output: 10 },
  "gpt-5-codex": { input: 1.25, cachedInput: 0.125, output: 10 },
  "gpt-5.2": { input: 1.75, cachedInput: 0.175, output: 14 },
  "gpt-5.2-codex": { input: 1.75, cachedInput: 0.175, output: 14 },
  "gpt-5.3-codex": { input: 1.75, cachedInput: 0.175, output: 14 },
  "gpt-5.4": { input: 2.5, cachedInput: 0.25, output: 15 },
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5 },
  "gpt-5.5": { input: 5, cachedInput: 0.5, output: 30 },
  "gpt-5.6-sol": { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 30 },
  "gpt-5.6-terra": { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 12 },
  "gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, output: 1.2 },
};

/** What an alias ran when the prices above were checked. A Claude turn's transcript names the concrete model
 *  of every request, so for one this only decides the price of a request whose entry names none. */
const MODEL_ALIASES: Readonly<Record<string, string>> = {
  fable: "claude-fable-5-2",
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
  "gpt-5.6": "gpt-5.6-sol",
};

/** Every model the table prices, newest first as the table lists them: what an owner may tick as one a member's employees run on. */
export function pricedModels(): string[] {
  return Object.keys(MODEL_PRICES).filter((model) => !MODEL_ALIASES[model]);
}

/** A model id without its provider prefix, context-window suffix or date. An alias stays an alias. */
export function bareModelId(model: string): string {
  const unprefixed = model.trim().toLowerCase().replace(/^(?:anthropic|openai|openai-codex):/, "");
  return unprefixed
    .replace(/\[1m\]$/, "")
    .replace(/-\d{8}$/, "")
    .replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

/** The concrete model the prices above took an alias to run, or undefined for anything else. */
export function pricedAliasTarget(alias: string): string | undefined {
  return MODEL_ALIASES[alias];
}

export function normalizeModelId(model: string): string {
  const bare = bareModelId(model);
  return MODEL_ALIASES[bare] ?? bare;
}

/** A concrete Claude model id the gateway prices, so knows to be real, whether or not the CLI offers it in its picker. */
export function isKnownClaudeModelId(model: string): boolean {
  return model.startsWith("claude-") && priceFor(model) !== undefined;
}

/** A Claude id the price table lists exactly: no date or other suffix read off it, which would pass an id nothing has ever run. */
export function isPricedClaudeModelId(model: string): boolean {
  return model.startsWith("claude-") && Object.hasOwn(MODEL_PRICES, model);
}

export function priceFor(model: string | undefined): ModelPrice | undefined {
  if (!model) return undefined;
  const normalized = normalizeModelId(model);
  if (normalized.startsWith("ollama/")) {
    return { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 };
  }
  return MODEL_PRICES[normalized];
}

const warnedUnpriced = new Set<string>();

/** Say once per model that its turns cannot be costed: nothing else names the model this table is missing. */
function warnUnpriced(model: string | undefined): void {
  if (!model || warnedUnpriced.has(model)) return;
  warnedUnpriced.add(model);
  logger.warn(`No known price for model "${model}": its turns are recorded as cost unknown, and no spend or budget counts them.`);
}

const warnedAliasTargets = new Set<string>();

/** Say once per model that an alias now runs one with no price, so it is named when the CLI lists its models rather than after a turn goes uncounted. */
export function warnUnpricedAliasTargets(targets: Readonly<Record<string, string>>): void {
  for (const [alias, model] of Object.entries(targets)) {
    if (priceFor(model) || warnedAliasTargets.has(model)) continue;
    warnedAliasTargets.add(model);
    logger.warn(`The Claude CLI resolves "${alias}" to "${model}", which has no known price: turns on it are recorded as cost unknown, and no spend or budget counts them.`);
  }
}

/** The prices one request pays: the long-prompt ones when the model has them and the prompt is long enough. */
function requestPrice(price: ModelPrice, promptTokens: number): ModelPrice {
  return price.longPrompt && promptTokens > price.longPrompt.aboveTokens ? price.longPrompt : price;
}

/** What `usage` cost, or undefined when `model` has no known price. Undefined is "unknown", never "free". */
export function costOfUsage(model: string | undefined, usage: ModelUsage): number | undefined {
  const base = priceFor(model);
  if (!base) {
    warnUnpriced(model);
    return undefined;
  }
  const { inputTokens = 0, cachedInputTokens = 0, cacheWriteInputTokens = 0, cacheWrite1hInputTokens = 0, outputTokens = 0 } = usage;
  const price = requestPrice(base, inputTokens + cachedInputTokens + cacheWriteInputTokens + cacheWrite1hInputTokens);
  const cacheWrite = price.cacheWrite ?? price.input;
  return (
    inputTokens * price.input
    + cachedInputTokens * price.cachedInput
    + cacheWriteInputTokens * cacheWrite
    + cacheWrite1hInputTokens * (price.cacheWrite1h ?? cacheWrite)
    + outputTokens * price.output
  ) / 1_000_000;
}
