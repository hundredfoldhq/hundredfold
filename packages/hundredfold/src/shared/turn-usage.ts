import type { ModelUsage } from "./model-pricing.js";
import type { TurnTokenUsage } from "./types.js";

/** The tokens of one count, by kind and with none inside another, as an entry for `EngineResult.usage`. The cache
 *  writes of every lifetime are one kind here. */
export function tokenUsageOf(model: string | undefined, usage: ModelUsage, cost?: number): TurnTokenUsage {
  const cacheWrite = (usage.cacheWriteInputTokens ?? 0) + (usage.cacheWrite1hInputTokens ?? 0);
  return {
    ...(model ? { model } : {}),
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.cachedInputTokens ?? 0,
    cacheWriteTokens: cacheWrite,
    ...(cost === undefined ? {} : { cost }),
  };
}

const noTokens = ({ inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 }: TurnTokenUsage) =>
  inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0;

/** `{ usage }` for a result, or nothing when there is none: an engine reports no usage by leaving the field out. */
export const usageField = (usage: TurnTokenUsage[] | undefined): { usage?: TurnTokenUsage[] } => (usage ? { usage } : {});

/** `into` plus `entry`. A cost is summed only over the entries that have one. */
function addEntry(into: TurnTokenUsage, entry: TurnTokenUsage): void {
  into.inputTokens += entry.inputTokens;
  into.outputTokens += entry.outputTokens;
  into.cacheReadTokens = (into.cacheReadTokens ?? 0) + (entry.cacheReadTokens ?? 0);
  into.cacheWriteTokens = (into.cacheWriteTokens ?? 0) + (entry.cacheWriteTokens ?? 0);
  if (entry.cost !== undefined) into.cost = (into.cost ?? 0) + entry.cost;
}

/**
 * Add entries up per model. Entries with nothing in them are left out, like the "<synthetic>" entries Claude Code
 * writes for its own notices; none left gives undefined, since a turn with no tokens reports none. A cost is absent
 * from a model's entry when none of its entries had one.
 */
export function mergeTokenUsage(entries: Iterable<TurnTokenUsage>): TurnTokenUsage[] | undefined {
  const byModel = new Map<string, TurnTokenUsage>();
  for (const entry of entries) {
    if (noTokens(entry)) continue;
    const met = byModel.get(entry.model ?? "");
    if (met) addEntry(met, entry);
    else byModel.set(entry.model ?? "", { ...entry });
  }
  return byModel.size > 0 ? [...byModel.values()] : undefined;
}
