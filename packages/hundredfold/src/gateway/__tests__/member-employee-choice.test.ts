import { describe, expect, it, vi } from "vitest";

// An engine that lists one model under two spellings, and another it lists once: the registry as an engine's own discovery can give it.
vi.mock("../../shared/models.js", () => ({
  getModelRegistry: () => ({
    claude: { models: [{ id: "sonnet" }, { id: "claude-sonnet-5-6" }, { id: "opus" }, { id: "haiku-unpriced-zzz" }] },
    opencode: { models: [{ id: "gpt-5.5" }] },
  }),
  claudeAliasTarget: () => undefined,
}));

import { memberChoices } from "../member-employee-choice.js";
import type { MemberAllowance } from "../../sessions/held/member-allowance.js";

const allowance = (models: string[], engines = ["claude"]): MemberAllowance => ({ on: true, engines, models } as unknown as MemberAllowance);

describe("what a board member may pick from", () => {
  it("offers a Claude model once, as the owner first ticked it, however many spellings the engine lists and the owner ticks", () => {
    const choices = memberChoices({} as never, allowance(["claude-sonnet-5-6", "sonnet", "claude-opus-5-6"]));
    expect(choices.engines).toEqual([{ engine: "claude", models: ["claude-sonnet-5-6", "claude-opus-5-6"] }]);
  });

  it("offers only what was ticked, and nothing of an engine that was not", () => {
    expect(memberChoices({} as never, allowance(["claude-opus-5-6"])).engines).toEqual([{ engine: "claude", models: ["claude-opus-5-6"] }]);
    expect(memberChoices({} as never, allowance(["claude-opus-5-6"], ["opencode"])).engines).toEqual([]);
    expect(memberChoices({} as never, undefined).engines).toEqual([]);
    expect(memberChoices({} as never, { ...allowance(["claude-opus-5-6"]), on: false }).engines).toEqual([]);
  });
});
