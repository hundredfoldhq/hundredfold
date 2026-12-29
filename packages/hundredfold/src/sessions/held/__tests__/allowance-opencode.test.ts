import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { chatTurnsWithoutCost, spendOfPerson } from "../../../calendar/runs/spend.js";
import { initDb } from "../../../shared/db.js";
import { pricedModels } from "../../../shared/model-pricing.js";
import type { ModelInfo } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { createSession, deleteSession, recordTurnAccounting } from "../../registry.js";
import { accountingOf } from "../../turn/accounting.js";
import { checkMemberTurn } from "../allowance-check.js";
import { allowanceChoices, allowMember, checkedAllowance, mayChoose, readAllowance, sameModel } from "../member-allowance.js";

/**
 * Members' own employees on opencode: what an owner may tick comes from opencode's own list of models and the price it states for each,
 * and what a turn on one costs is counted against the limit, with a turn nobody could price held as unknown and a free one counted as free.
 */

/** opencode's catalogue as the gateway holds it. `null` is one that could not be read. */
const catalogue = vi.hoisted(() => ({ models: null as ModelInfo[] | null }));
vi.mock("../../../shared/opencode-catalogue.js", async (importActual) => {
  const actual = await importActual<typeof import("../../../shared/opencode-catalogue.js")>();
  return {
    ...actual,
    opencodeCatalogue: () => catalogue.models,
    opencodePricedCatalogue: () => (catalogue.models?.some((model) => model.cost) ? catalogue.models : null),
    opencodeModelCost: (id: string) => catalogue.models?.find((model) => model.id === id)?.cost,
  };
});
// The registry as opencode's discovery gives it, for the model the held check's chats run on.
vi.mock("../../../shared/models.js", async (importActual) => ({
  ...(await importActual<typeof import("../../../shared/models.js")>()),
  effortLevelsForModel: () => [],
  getModelRegistry: () => ({
    claude: { models: [{ id: "sonnet", supportsEffort: false, effortLevels: [] }] },
    opencode: { models: (catalogue.models ?? []).map((model) => ({ id: model.id, supportsEffort: false, effortLevels: [] })) },
  }),
}));

const { modelForCheck } = await import("../check/model.js");

const model = (id: string, cost?: { input: number; output: number }): ModelInfo => ({ id, label: id, supportsEffort: false, effortLevels: [], ...(cost ? { cost } : {}) });
const GO = "opencode-go/glm-5.3";
const ZEN_FREE = "opencode/big-pickle";
const NO_PRICE = "openrouter/plain-listed";
const CATALOGUE = [model(GO, { input: 1.4, output: 4.4 }), model(ZEN_FREE, { input: 0, output: 0 }), model(NO_PRICE), model("ollama/llama3")];

const db = () => initDb();
const config = {} as never;
const made: string[] = [];
let n = 0;
const member = (): string => memberIdentity(createUser(db(), { email: `oc-${Math.random()}@example.test`, displayName: "Mel", passwordHash: null, createdBy: "test" }).id);
const allow = (models: string[], person = member(), engines: Array<"claude" | "opencode"> = ["opencode"], limitUsd = 10): string => {
  allowMember(db(), person, { limitUsd, engines, models, account: null }, "@operator", new Date(Date.now() - 60_000).toISOString());
  return person;
};

beforeEach(() => { catalogue.models = CATALOGUE; });
afterEach(() => { for (const id of made.splice(0)) deleteSession(id); });

describe("what an owner may tick", () => {
  it("is every opencode model whose record states a price, free ones too, under opencode; Claude's stay the gateway's table", () => {
    const choices = allowanceChoices(config);
    expect(choices.modelsByEngine.opencode).toEqual([GO, ZEN_FREE, "ollama/llama3"]);
    expect(choices.modelsByEngine.claude).toEqual(expect.arrayContaining(["claude-sonnet-5-5"]));
    expect(choices.modelsByEngine.claude.every((id) => id.startsWith("claude-"))).toBe(true);
    // The flat list is what it was (the price table's, OpenAI's entries too), with opencode's after.
    expect(choices.models).toEqual([...pricedModels(), ...choices.modelsByEngine.opencode]);
    expect(choices.models).toContain("gpt-5.5");
    expect(choices.modelsByEngine.claude).not.toContain("gpt-5.5");
    expect(choices.opencodeCatalogue).toBe(true);
  });

  it("offers no opencode model, and says why, when opencode's list could not be read", () => {
    catalogue.models = null;
    const choices = allowanceChoices(config);
    expect(choices.modelsByEngine.opencode).toEqual([]);
    expect(choices.opencodeCatalogue).toBe(false);
    expect(choices.modelsByEngine.claude.length).toBeGreaterThan(0);
  });
});

describe("saving what is ticked", () => {
  const save = (models: string[]) => checkedAllowance({ limitUsd: 5, engines: ["opencode"], models }, config);

  it("takes an opencode-go model, an opencode zen model and a free one, beside a Claude one", () => {
    expect(save([GO, ZEN_FREE, "ollama/llama3", "claude-sonnet-5-5"])).toMatchObject({ models: [GO, ZEN_FREE, "ollama/llama3", "claude-sonnet-5-5"] });
  });

  it("refuses a listed model that states no price, with the reason", () => {
    expect(save([NO_PRICE])).toEqual({ error: `${NO_PRICE} has no known price in opencode's list, so what it costs cannot be counted against the limit` });
  });

  it("refuses a model opencode does not offer, and an id with different letters or an alias: ids are compared exactly", () => {
    expect(save(["opencode-go/not-a-model"])).toEqual({ error: "opencode-go/not-a-model is not a model opencode offers on this gateway" });
    expect(save([GO.toUpperCase()])).toMatchObject({ error: expect.stringContaining("is not a model opencode offers") });
    expect(save(["glm-5.3"])).toMatchObject({ error: "glm-5.3 has no known price, so what it costs cannot be counted against the limit" });
  });

  it("says that opencode's list could not be read, rather than that the model has no price, when it could not", () => {
    catalogue.models = null;
    expect(save([GO])).toEqual({ error: expect.stringMatching(/cannot be checked: opencode's list of models could not be read.*Try again/) });
    // What the gateway's own table prices does not wait for it.
    expect(save(["claude-sonnet-5-5", "ollama/llama3"])).toMatchObject({ models: ["claude-sonnet-5-5", "ollama/llama3"] });
  });

  it("gives one reason for each model that is refused", () => {
    expect(save([GO, NO_PRICE, "mystery"])).toEqual({ error: expect.stringMatching(/has no known price in opencode's list.*; mystery has no known price/) });
  });
});

describe("which model may be chosen", () => {
  it("compares opencode ids exactly and never as an alias", () => {
    expect(sameModel(GO, GO)).toBe(true);
    expect(sameModel(GO, GO.toUpperCase())).toBe(false);
    expect(sameModel(GO, "glm-5.3")).toBe(false);
    expect(sameModel("ollama/llama3", "ollama/llama3")).toBe(true);
    expect(sameModel("ollama/llama3", "ollama/other")).toBe(false);
    // Claude's dated and aliased spellings are still one model.
    expect(sameModel("sonnet", "claude-sonnet-5-6")).toBe(true);
  });

  it("lets an employee on opencode run on a ticked opencode model and on no other", () => {
    const ticked = readAllowance(db(), allow([GO]));
    expect(mayChoose(ticked, "opencode", GO)).toBe(true);
    expect(mayChoose(ticked, "opencode", "opencode-go/glm-5.4")).toBe(false);
    expect(mayChoose(ticked, "claude", GO)).toBe(false);
  });

  it("is the first ticked opencode model, in the order opencode lists them, that the held check's chats run on", () => {
    db().exec("DELETE FROM member_employee_allowance");
    allow([ZEN_FREE, GO]);
    expect(modelForCheck(db(), config, "opencode")).toEqual({ model: GO });
    expect(modelForCheck(db(), config, "claude")).toEqual({});
  });
});

describe("counting a turn on an opencode model", () => {
  const SINCE = "2000-01-01T00:00:00.000Z";
  const chat = (person: string): string => {
    const { id } = createSession({ engine: "opencode", source: "web", sourceRef: `oc-chat-${n += 1}` } as never);
    made.push(id);
    db().prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(id, person, new Date().toISOString());
    return id;
  };
  const settle = (session: string, modelId: string, result: { cost?: number; tokens?: boolean }) =>
    recordTurnAccounting(session, accountingOf({
      sessionId: "e", result: "ok", numTurns: 1, ...(result.cost === undefined ? {} : { cost: result.cost }),
      ...(result.tokens === false ? {} : { usage: [{ inputTokens: 400, outputTokens: 60 }] }),
    }, modelId), { receipt: true });
  const turn = (person: string, modelId: string) => checkMemberTurn(db(), config, { person, toolset: "held-chat", engine: "opencode", model: modelId });

  it("counts the cost opencode reports against the limit", () => {
    const person = allow([GO], member(), ["opencode"], 0.5);
    const session = chat(person);
    expect(turn(person, GO)).toEqual({ ok: true });
    settle(session, GO, { cost: 0.6 });
    expect(spendOfPerson(db(), person, SINCE).costUsd).toBeCloseTo(0.6);
    expect(turn(person, GO)).toMatchObject({ ok: false, reason: "limit" });
  });

  it("holds the member on a turn of a priced model that reported tokens and no cost: unknown, never free", () => {
    const person = allow([GO]);
    settle(chat(person), GO, {});
    expect(chatTurnsWithoutCost(db(), person, SINCE)).toBe(1);
    expect(turn(person, GO)).toMatchObject({ ok: false, reason: "cost-unknown" });
    // And one that reported a cost of 0 beside tokens, which opencode leaves out as it does for a missing one.
    const other = allow([GO]);
    settle(chat(other), GO, { cost: 0 });
    expect(turn(other, GO)).toMatchObject({ ok: false, reason: "cost-unknown" });
  });

  it("does not hold the member on a turn of a free model: its cost is known, and it is nothing", () => {
    for (const free of [ZEN_FREE, "ollama/llama3"]) {
      const person = allow([free]);
      const session = chat(person);
      settle(session, free, {});
      settle(session, free, { cost: 0 });
      expect(chatTurnsWithoutCost(db(), person, SINCE)).toBe(0);
      expect(spendOfPerson(db(), person, SINCE).costUsd).toBe(0);
      expect(turn(person, free)).toEqual({ ok: true });
    }
  });

  it("holds the member on a turn of a model whose price was never in the catalogue: not known to be free", () => {
    const person = allow([GO]);
    settle(chat(person), NO_PRICE, {});
    expect(turn(person, GO)).toMatchObject({ ok: false, reason: "cost-unknown" });
  });

  it("is not held by a turn that reached no model and so reported no tokens", () => {
    const person = allow([GO]);
    settle(chat(person), GO, { tokens: false });
    expect(chatTurnsWithoutCost(db(), person, SINCE)).toBe(0);
    expect(turn(person, GO)).toEqual({ ok: true });
  });

  it("does not hold the member on a turn of a free model recorded before such turns were written with a cost of 0", () => {
    // A turn as an earlier version stored it: tokens, and no cost, on a model that is free.
    const person = allow([ZEN_FREE, "ollama/llama3"]);
    for (const free of [ZEN_FREE, "ollama/llama3"]) {
      const session = chat(person);
      db().prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'opencode', ?, 'web', ?, 1, NULL, 10, 2)")
        .run(`legacy-${n += 1}`, session, free, Date.now());
    }
    expect(chatTurnsWithoutCost(db(), person, SINCE)).toBe(0);
    // And one on a model that is not known to be free still is.
    db().prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'opencode', ?, 'web', ?, 1, NULL, 10, 2)")
      .run(`legacy-${n += 1}`, chat(person), NO_PRICE, Date.now());
    expect(chatTurnsWithoutCost(db(), person, SINCE)).toBe(1);
  });

  it("holds the member for a turn with one free and one unpriced model among its entries", () => {
    const person = allow([ZEN_FREE, "ollama/llama3"]);
    const session = chat(person);
    for (const model of [ZEN_FREE, NO_PRICE]) {
      db().prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'opencode', ?, 'web', ?, 1, NULL, 10, 2)")
        .run("mixed-turn", session, model, Date.now());
    }
    expect(chatTurnsWithoutCost(db(), person, SINCE)).toBe(1);
  });

  it("clears the hold when an owner saves the allowance again", () => {
    const person = allow([GO]);
    settle(chat(person), GO, {});
    expect(turn(person, GO)).toMatchObject({ reason: "cost-unknown" });
    allowMember(db(), person, { limitUsd: 10, engines: ["opencode"], models: [GO], account: null }, "@operator", new Date(Date.now() + 5).toISOString());
    return new Promise<void>((resolve) => setTimeout(() => { expect(turn(person, GO)).toEqual({ ok: true }); resolve(); }, 20));
  });
});
