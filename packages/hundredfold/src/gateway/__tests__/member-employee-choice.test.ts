import { describe, expect, it, vi } from "vitest";

// An engine that lists one model under two spellings, and another it lists once: the registry as an engine's own discovery can give it.
vi.mock("../../shared/models.js", () => ({
  getModelRegistry: () => ({
    claude: { models: [{ id: "sonnet" }, { id: "claude-sonnet-5-6" }, { id: "opus" }, { id: "haiku-unpriced-zzz" }] },
    opencode: { models: [{ id: "gpt-5.5" }] },
  }),
}));

import { memberChoices } from "../member-employee-choice.js";
import type { MemberAllowance } from "../../sessions/held/member-allowance.js";

const allowance = (models: string[], engines = ["claude"]): MemberAllowance => ({ on: true, engines, models } as unknown as MemberAllowance);

describe("what a board member may pick from", () => {
  it("offers a model once, in the engine's first spelling, however many the engine lists it under and the owner ticks it as", () => {
    const choices = memberChoices({} as never, allowance(["claude-sonnet-5-6", "sonnet", "claude-opus-5-6"]));
    expect(choices.engines).toEqual([{ engine: "claude", models: ["sonnet", "opus"] }]);
  });

  it("offers only what was ticked, and nothing of an engine that was not", () => {
    expect(memberChoices({} as never, allowance(["claude-opus-5-6"])).engines).toEqual([{ engine: "claude", models: ["opus"] }]);
    expect(memberChoices({} as never, allowance(["claude-opus-5-6"], ["opencode"])).engines).toEqual([]);
    expect(memberChoices({} as never, undefined).engines).toEqual([]);
    expect(memberChoices({} as never, { ...allowance(["claude-opus-5-6"]), on: false }).engines).toEqual([]);
  });
});
