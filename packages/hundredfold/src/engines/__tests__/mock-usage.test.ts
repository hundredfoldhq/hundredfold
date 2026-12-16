import { describe, expect, it } from "vitest";
import { MockEngine, MOCK_USAGE } from "../mock.js";

describe("MockEngine usage", () => {
  it("reports the same fixed, non-zero tokens every run, so e2e has data, and only for the cost it reports", async () => {
    const engine = new MockEngine();
    const first = await engine.run({ prompt: "a", cwd: "/tmp" } as never);
    const second = await engine.run({ prompt: "b", cwd: "/tmp" } as never);
    expect(first.usage).toEqual(MOCK_USAGE);
    expect(second.usage).toEqual(first.usage);
    expect(first.usage![0]!.inputTokens).toBeGreaterThan(0);
    expect(first.usage![0]!.outputTokens).toBeGreaterThan(0);
    expect(first.usage![0]!.cost).toBe(first.cost);
  });

  it("hands each run its own copy, which no caller can change for the next", async () => {
    const engine = new MockEngine();
    const first = await engine.run({ prompt: "a", cwd: "/tmp" } as never);
    first.usage![0]!.inputTokens = 0;
    expect((await engine.run({ prompt: "b", cwd: "/tmp" } as never)).usage![0]!.inputTokens).toBe(MOCK_USAGE[0]!.inputTokens);
  });
});
