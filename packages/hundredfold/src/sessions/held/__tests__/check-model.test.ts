import { beforeEach, describe, expect, it, vi } from "vitest";
import { initDb } from "../../../shared/db.js";
import { allowMember, turnOffMember } from "../member-allowance.js";

// The registry as an engine's own discovery can give it: Claude Code with a model that takes an effort, opencode with one that does not.
vi.mock("../../../shared/models.js", () => ({
  getModelRegistry: () => ({
    claude: { defaultModel: "haiku", models: [{ id: "haiku", supportsEffort: false, effortLevels: [] }, { id: "sonnet", supportsEffort: true, effortLevels: ["low", "medium", "high"] }, { id: "opus", supportsEffort: true, effortLevels: ["medium", "high"] }] },
    opencode: { models: [{ id: "gpt-5.5", supportsEffort: false, effortLevels: [] }] },
  }),
  effortLevelsForModel: (_config: unknown, engine: string, model: string) =>
    ({ claude: { "claude-sonnet-5-6": ["low", "medium", "high"], "claude-opus-5-6": ["medium", "high"] } as Record<string, string[]>, opencode: {} as Record<string, string[]> })[engine as "claude" | "opencode"]?.[model] ?? [],
}));

const { modelForCheck } = await import("../check/model.js");

const db = () => initDb();
const person = (n: number) => `user:check-model-${n}`;
const allow = (n: number, engines: Array<"claude" | "opencode">, models: string[]) => allowMember(db(), person(n), { limitUsd: 10, engines, models, account: null }, "@operator");
beforeEach(() => { db().exec("DELETE FROM member_employee_allowance"); });

describe("the model the check's chats run on", () => {
  it("is one the owners ticked for members on that engine, at the lowest effort it takes", () => {
    allow(1, ["claude"], ["claude-sonnet-5-6"]);
    expect(modelForCheck(db(), {} as never, "claude")).toEqual({ model: "claude-sonnet-5-6", effort: "low" });
  });

  it("takes no effort that the model does not list, and none for an engine whose models take none", () => {
    allow(1, ["claude", "opencode"], ["claude-opus-5-6", "gpt-5.5"]);
    expect(modelForCheck(db(), {} as never, "claude")).toEqual({ model: "claude-opus-5-6" });
    expect(modelForCheck(db(), {} as never, "opencode")).toEqual({ model: "gpt-5.5" });
  });

  it("is the engine's own default only when nobody has ticked a model on that engine, or the owners have turned them off", () => {
    expect(modelForCheck(db(), {} as never, "claude")).toEqual({});
    allow(1, ["opencode"], ["gpt-5.5"]);
    expect(modelForCheck(db(), {} as never, "claude")).toEqual({});
    allow(2, ["claude"], ["claude-sonnet-5-6"]);
    turnOffMember(db(), person(2), "@operator");
    expect(modelForCheck(db(), {} as never, "claude")).toEqual({});
  });
});
