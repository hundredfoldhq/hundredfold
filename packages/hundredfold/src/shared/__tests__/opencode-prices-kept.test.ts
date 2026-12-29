import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "../types.js";
import type { OpencodeDiscovery } from "../opencode-discovery.js";

/**
 * What opencode's own catalogue says models cost outlives a refresh that brings no prices: the plain list standing in for a slow
 * `--verbose`, a discovery that fails. Without that, a free model's turn is recorded as a cost nobody knows and the owners' choices empty out.
 */
type Answer = () => OpencodeDiscovery | Promise<OpencodeDiscovery>;
const discoveries: Answer[] = [];
vi.mock("../opencode-discovery.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../opencode-discovery.js")>()),
  discoverOpencodeModels: vi.fn(async () => (discoveries.shift() ?? (() => ({ models: [], detailed: false })))()),
}));

const catalogue = await import("../opencode-catalogue.js");
const { isKnownFreeModel } = await import("../known-free-model.js");

const model = (id: string, cost?: { input: number; output: number }): ModelInfo => ({ id, label: id, supportsEffort: false, effortLevels: [], ...(cost ? { cost } : {}) });
const withPrices = (): OpencodeDiscovery => ({ detailed: true, models: [model("p/free", { input: 0, output: 0 }), model("p/paid", { input: 1, output: 2 })] });
const plainList = (): OpencodeDiscovery => ({ detailed: false, models: [model("p/free"), model("p/paid")] });
const refresh = (bin: string | null) => catalogue.refreshOpencodeCatalogue(bin, () => {});

afterEach(async () => {
  discoveries.length = 0;
  await refresh(null);
});

describe("the prices opencode's catalogue stated", () => {
  it("are held from an answer that has them", async () => {
    discoveries.push(withPrices);
    await refresh("opencode");
    expect(catalogue.opencodeModelCost("p/paid")).toEqual({ input: 1, output: 2 });
    expect(isKnownFreeModel("p/free")).toBe(true);
    expect(isKnownFreeModel("p/paid")).toBe(false);
    expect(catalogue.opencodePricedCatalogue()?.map((m) => m.id)).toEqual(["p/free", "p/paid"]);
  });

  it("stay through a refresh that brings only the plain list, which replaces what the registry serves and not the prices", async () => {
    discoveries.push(withPrices, plainList);
    await refresh("opencode");
    await refresh("opencode");
    expect(catalogue.opencodeCatalogue()?.every((m) => m.cost === undefined)).toBe(true);
    expect(catalogue.opencodeModelCost("p/paid")).toEqual({ input: 1, output: 2 });
    expect(isKnownFreeModel("p/free")).toBe(true);
  });

  it("stay through a refresh that fails", async () => {
    discoveries.push(withPrices, () => { throw new Error("opencode would not answer"); });
    await refresh("opencode");
    await refresh("opencode");
    expect(catalogue.opencodeCatalogue()).toBeNull();
    expect(isKnownFreeModel("p/free")).toBe(true);
    expect(catalogue.opencodePricedCatalogue()).not.toBeNull();
  });

  it("are replaced by the next answer that has prices, and gone when opencode is not on the host", async () => {
    discoveries.push(withPrices, () => ({ detailed: true, models: [model("p/free", { input: 3, output: 3 })] }));
    await refresh("opencode");
    await refresh("opencode");
    expect(isKnownFreeModel("p/free")).toBe(false);
    expect(catalogue.opencodeModelCost("p/paid")).toBeUndefined();
    await refresh(null);
    expect(catalogue.opencodePricedCatalogue()).toBeNull();
  });

  it("are not there when opencode's list never stated any", async () => {
    discoveries.push(plainList);
    await refresh("opencode");
    expect(catalogue.opencodePricedCatalogue()).toBeNull();
    expect(isKnownFreeModel("p/free")).toBe(false);
  });
});
