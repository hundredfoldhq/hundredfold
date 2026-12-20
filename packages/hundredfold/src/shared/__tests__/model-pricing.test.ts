import { describe, expect, it } from "vitest";
import { CLAUDE_ALIAS_IDS, parseAnthropicModels } from "../claude-models.js";
import { costOfUsage, priceFor } from "../model-pricing.js";
import { synthesizeFromEngineConfig } from "../models.js";
import type { HundredfoldConfig } from "../types.js";

/** The model list a fresh install offers, for the engines whose turns are priced from this table. */
function defaultModelIds(): string[] {
  const registry = synthesizeFromEngineConfig({ engines: {} } as unknown as HundredfoldConfig);
  return ["claude", "codex"].flatMap((engine) => registry[engine].models.map((model) => model.id));
}

describe("model pricing", () => {
  it("prices every model in the default model list", () => {
    const ids = defaultModelIds();
    expect(ids).toEqual(expect.arrayContaining([...CLAUDE_ALIAS_IDS]));
    expect(ids.filter((id) => priceFor(id) === undefined)).toEqual([]);
  });

  it("prices the current Claude generation by its concrete ids", () => {
    const ids = ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
    expect(ids.filter((id) => priceFor(id) === undefined)).toEqual([]);
  });

  it("prices an alias as the model the catalogue resolves it to", () => {
    const catalogue = parseAnthropicModels({
      data: [
        { id: "claude-fable-5-2", display_name: "Claude Fable 5.2", created_at: "2026-10-20T00:00:00Z" },
        { id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", created_at: "2026-09-20T00:00:00Z" },
        { id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-09-10T00:00:00Z" },
        { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", created_at: "2026-09-05T00:00:00Z" },
        { id: "claude-opus-5", display_name: "Claude Opus 5", created_at: "2026-07-20T00:00:00Z" },
        { id: "claude-sonnet-5", display_name: "Claude Sonnet 5", created_at: "2026-06-20T00:00:00Z" },
      ],
    });
    for (const alias of CLAUDE_ALIAS_IDS) {
      const label = catalogue.models.find((model) => model.id === alias)?.label;
      const concrete = catalogue.models.find((model) => model.id !== alias && model.label === label)?.id;
      expect(priceFor(alias), alias).toEqual(priceFor(concrete));
    }
  });

  it("prices Claude Code's extended-context variant as its base model", () => {
    expect(priceFor("opus[1m]")).toEqual(priceFor("opus"));
    expect(priceFor("claude-sonnet-5-5[1m]")).toEqual(priceFor("claude-sonnet-5-5"));
  });

  it("charges a one-hour cache write at twice the input price", () => {
    const cost = (usage: Parameters<typeof costOfUsage>[1]) => costOfUsage("claude-opus-5-5", usage);
    expect(cost({ cacheWriteInputTokens: 1_000_000 })).toBe(5);
    expect(cost({ cacheWrite1hInputTokens: 1_000_000 })).toBe(8);
  });

  it("charges a Haiku 5.5 request over 100,000 prompt tokens at the long-prompt price, cached tokens included", () => {
    const atThreshold = costOfUsage("claude-haiku-5-5", { inputTokens: 10_000, cachedInputTokens: 90_000, outputTokens: 1_000 });
    const overThreshold = costOfUsage("claude-haiku-5-5", { inputTokens: 10_001, cachedInputTokens: 90_000, outputTokens: 1_000 });
    expect(atThreshold).toBeCloseTo(0.0024, 10);
    expect(overThreshold).toBeCloseTo(0.0120005, 10);
  });

  it("leaves unknown models unpriced", () => {
    expect(priceFor("some-model-nobody-priced")).toBeUndefined();
  });

  it("normalizes dated Claude and provider-prefixed Codex model ids", () => {
    expect(priceFor("claude-opus-5-20260501")).toEqual(priceFor("claude-opus-5"));
    expect(priceFor("openai-codex:gpt-5.5")).toEqual(priceFor("gpt-5.5"));
  });

  it("prices fresh input, cache reads, cache writes, and output separately", () => {
    const mostlyCached = costOfUsage("claude-opus-5", {
      inputTokens: 50_000,
      cachedInputTokens: 900_000,
      cacheWriteInputTokens: 50_000,
      outputTokens: 10_000,
    });
    const allFresh = costOfUsage("claude-opus-5", {
      inputTokens: 1_000_000,
      outputTokens: 10_000,
    });

    expect(mostlyCached).toBe(1.2625);
    expect(allFresh).toBe(5.25);
    expect(mostlyCached).toBeLessThan(allFresh! / 4);
  });
});
