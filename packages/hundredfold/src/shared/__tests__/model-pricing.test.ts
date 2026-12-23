import { describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { CLAUDE_ALIAS_IDS, parseClaudeCliModels } from "../claude-models.js";
import { CLI_SIGNED_OUT_MODELS } from "./helpers/claude-cli-fixtures.js";
import { costOfUsage, priceFor, warnUnpricedAliasTargets } from "../model-pricing.js";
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
    const ids = ["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"];
    expect(ids.filter((id) => priceFor(id) === undefined)).toEqual([]);
  });

  it("prices every alias target the CLI reports, and each alias as its target", () => {
    const { aliasTargets = {} } = parseClaudeCliModels({ models: CLI_SIGNED_OUT_MODELS });
    expect(Object.keys(aliasTargets).sort()).toEqual([...CLAUDE_ALIAS_IDS].sort());
    for (const [alias, target] of Object.entries(aliasTargets)) {
      expect(priceFor(target), target).toBeDefined();
      expect(priceFor(alias), alias).toBe(priceFor(target));
    }
  });

  it("warns once about an alias that resolves to a model with no price", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    warnUnpricedAliasTargets({ opus: "claude-opus-99", sonnet: "claude-sonnet-5-6[1m]" });
    warnUnpricedAliasTargets({ opus: "claude-opus-99" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('"opus" to "claude-opus-99"');
    warn.mockRestore();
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
