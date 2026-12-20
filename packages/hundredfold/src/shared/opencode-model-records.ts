import type { ModelInfo } from "./types.js";
import { cloneFromApiRecord, collectClone, costFromRecord, type CloneSink } from "./opencode-clone.js";

/**
 * What opencode says about one model, as `opencode-models.ts` reads it: the
 * JSON record 1.x prints under each `models --verbose` line, and the records
 * 2.x's server returns from `GET /api/model`. Both carry the same
 * `limit.context` and `variants`; only their framing differs.
 */

/** One `provider/model` line. The model half may itself contain slashes
 *  (`openrouter/meta-llama/llama-4`), so only the FIRST slash is structural —
 *  the same split the engine does when handing `-m` back to opencode. */
export const MODEL_LINE = /^([A-Za-z0-9_.-]+)\/(\S+)$/;

/** One model's record (or the API's whole answer) as an object, or undefined
 *  when the text is not JSON or not an object. */
export function parseRecord(json: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** `limit.context` of a record, or undefined when it is missing or not a
 *  positive number. */
export function contextWindowOf(record: Record<string, unknown>): number | undefined {
  const limit = record.limit as { context?: unknown } | null | undefined;
  const context = limit?.context;
  return typeof context === "number" && Number.isFinite(context) && context > 0 ? context : undefined;
}

/** What a record says the model costs, in USD per million tokens: 1.x gives `cost` as one object, 2.x as a list of tiers, of which the base
 *  price is the entry with no `tier` (else the first, whatever order the list comes in, so a tier for long prompts never prices the model).
 *  Undefined when it states no input and output price: such a model's price is not known, which is not free. */
export function costOfRecord(record: Record<string, unknown>): { input: number; output: number } | undefined {
  const list = Array.isArray(record.cost) ? record.cost : undefined;
  const base = list?.find((entry) => typeof entry === "object" && entry !== null && !("tier" in entry)) ?? list?.[0];
  const cost = costFromRecord(list ? base : record.cost);
  return cost ? { input: cost.input, output: cost.output } : undefined;
}

const statedPrice = (record: Record<string, unknown>): Pick<ModelInfo, "cost"> => {
  const cost = costOfRecord(record);
  return cost ? { cost } : {};
};

/** The effort levels a record's `variants` name, in the order opencode lists
 *  them. 1.x gives an object keyed by level; 2.x's API gives an array of
 *  `{id}`. Missing, null, empty or any other shape names none. */
export function effortLevelsOf(record: Record<string, unknown>): string[] {
  const variants = record.variants;
  let names: unknown[] = [];
  if (Array.isArray(variants)) names = variants.map((v) => (v as { id?: unknown } | null)?.id);
  else if (variants && typeof variants === "object") names = Object.keys(variants);
  return [...new Set(names.filter((n): n is string => typeof n === "string" && n.trim() !== ""))];
}

/** One `model.list` record as a model, or undefined when it is not a usable,
 *  enabled `providerID` + `id` record. */
function modelFromApiRecord(item: unknown): ModelInfo | undefined {
  if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
  const record = item as Record<string, unknown>;
  if (record.enabled === false) return undefined;
  const { providerID, id: modelId } = record;
  if (typeof providerID !== "string" || typeof modelId !== "string") return undefined;
  const id = `${providerID}/${modelId}`;
  if (!MODEL_LINE.test(id)) return undefined;
  const model: ModelInfo = { id, label: modelId, supportsEffort: false, effortLevels: [], ...statedPrice(record) };
  const window = contextWindowOf(record);
  if (window !== undefined) model.contextWindow = window;
  const levels = effortLevelsOf(record);
  if (levels.length > 0) {
    model.supportsEffort = true;
    model.effortLevels = levels;
  }
  return model;
}

/**
 * Parse `opencode api model.list` output (OpenCode 2.x): `{data: [record…]}`,
 * where each record names its model as `providerID` plus `id` and carries the
 * same `limit.context` and `variants` (an array of `{id}`) as a 1.x record.
 *
 * The ids are the `provider/model` lines plain `opencode models` prints, and
 * the list is sorted by id, close to that command's order (which differs only
 * for ids with unusual characters, such as `~`), rather than the API's own
 * order by release date, so the picker does not reshuffle with each release.
 * A record opencode marks `enabled: false` is left out, as its own clients do.
 * Output that is not that shape gives no models. `clones` collects the clone
 * records of the providers it wants (opencode-clone.ts).
 */
export function parseOpencodeApiModels(output: string, clones?: CloneSink): ModelInfo[] {
  const data = parseRecord(output.trim())?.data;
  if (!Array.isArray(data)) return [];
  const models = new Map<string, ModelInfo>();
  for (const item of data) {
    const model = modelFromApiRecord(item);
    if (!model || models.has(model.id)) continue;
    models.set(model.id, model);
    // Only the first record of a model is cloned, as only its first is listed.
    const slash = model.id.indexOf("/");
    collectClone(clones, model.id.slice(0, slash), cloneFromApiRecord(model.id.slice(slash + 1), item as Record<string, unknown>));
  }
  return [...models.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
