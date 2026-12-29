import { describe, expect, it, vi } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";
import { answer, catalogue, config, employee, handleRateLimit, hopsOf, limited, limitedTurn, newSession, reg, scripted, useWalkHarness, who } from "./fallback-walk-harness.js";

/** Every move derives its model from the chat's own, through its own engine's `fallbackModelMap`, and the notice names it. */

useWalkHarness();

const CODEX_THEN_OPENCODE = [{ engine: "codex" }, { engine: "opencode" }];

function listModels(): void {
  const entry = (...ids: string[]) => ({ available: true, defaultModel: ids[0], models: ids.map((id) => ({ id })) });
  catalogue.value = { claude: entry("opus", "sonnet"), codex: entry("gpt", "gpt-mapped"), opencode: entry("p/default", "p/mapped", "p/from-codex") };
}

/** The harness's config with a `fallbackModelMap` on Claude, and one on Codex. */
function withMaps(claude: Record<string, string>, codex: Record<string, string> = {}): HundredfoldConfig {
  const { engines } = config;
  return { ...config, engines: { ...engines, claude: { ...engines.claude, fallbackModelMap: claude }, codex: { ...engines.codex, fallbackModelMap: codex } } } as HundredfoldConfig;
}

/** Runs one turn of an `opus` Claude chat whose first stand-in is limited too: what each stand-in ran, and what the hops named. */
async function twoMoves(cfg: HundredfoldConfig) {
  listModels();
  const { engines, calls } = scripted((_call, n) => (n === 1 ? limited() : answer("served")));
  const id = newSession();
  const { opts } = limitedTurn(id, employee({ fallback: CODEX_THEN_OPENCODE }), engines);
  await handleRateLimit({ ...opts, config: cfg });
  return {
    ran: calls.map((call) => [call.engine, call.model]),
    named: hopsOf(id).map((hop) => hop.toLabel).reverse(), // oldest move first
    row: reg.getSession(id)!.model,
  };
}

describe("a second move onto another engine", () => {
  it("does not read the map of the engine being left", async () => {
    expect(await twoMoves(withMaps({ opus: "gpt-mapped" }, { "gpt-mapped": "p/from-codex" }))).toEqual({
      ran: [["codex", "gpt-mapped"], ["opencode", undefined]],
      named: ["codex · gpt-mapped", "opencode"],
      row: null,
    });
  });

  it("reads the chat's own map again, and runs the model the notice names", async () => {
    expect(await twoMoves(withMaps({ opus: "p/mapped" }))).toEqual({
      ran: [["codex", "gpt"], ["opencode", "p/mapped"]],
      named: ["codex", "opencode · p/mapped"],
      row: "p/mapped",
    });
  });
});

describe("the notice of a move onto another Claude account", () => {
  it("names the model the account's map gives, which is the one that ran", async () => {
    listModels();
    const { claude } = config.engines;
    const accounts = { ...claude.accounts, A: { ...claude.accounts!.A, fallbackModelMap: { opus: "sonnet" } } };
    const cfg = { ...config, engines: { ...config.engines, claude: { ...claude, accounts } } } as HundredfoldConfig;
    const { engines, calls } = scripted((_call, n) => (n === 1 ? limited() : answer("served")));
    const id = newSession();
    const { opts } = limitedTurn(id, employee({ fallback: [{ engine: "claude", profile: "B" }, { engine: "claude", profile: "C" }] }), engines);
    await handleRateLimit({ ...opts, config: cfg });
    expect(calls.map(who)).toEqual(["B/sonnet", "C/sonnet"]);
    expect(hopsOf(id).map((hop) => [hop.fromLabel, hop.toLabel])).toEqual([
      ["claude \u00b7 B \u00b7 sonnet", "claude \u00b7 C \u00b7 sonnet"],
      ["claude \u00b7 A \u00b7 opus", "claude \u00b7 B \u00b7 sonnet"],
    ]);
  });
});

describe("the notice of a later turn's move", () => {
  it("names the stand-in it leaves by the model that was running there", async () => {
    listModels();
    const { claude } = config.engines;
    const accounts = { ...claude.accounts, A: { ...claude.accounts!.A, fallbackModelMap: { opus: "sonnet" } } };
    const cfg = { ...config, engines: { ...config.engines, claude: { ...claude, accounts } } } as HundredfoldConfig;
    const worker = employee({ fallback: [{ engine: "claude", profile: "B" }, { engine: "claude", profile: "C" }] });
    const { engines, calls } = scripted(() => answer("served"));
    const id = newSession();
    // The first turn moves to B; the second is limited there and moves on to C.
    await handleRateLimit({ ...limitedTurn(id, worker, engines).opts, config: cfg });
    await handleRateLimit({ ...limitedTurn(id, worker, engines).opts, config: cfg });
    expect(calls.map(who)).toEqual(["B/sonnet", "C/sonnet"]);
    expect(hopsOf(id)[0]).toMatchObject({ fromLabel: "claude \u00b7 B \u00b7 sonnet", toLabel: "claude \u00b7 C \u00b7 sonnet" });
  });
});

describe("a chain that ran out over several turns", () => {
  it("names each link it tried by the model that ran there", async () => {
    listModels();
    const { claude } = config.engines;
    const accounts = { ...claude.accounts, A: { ...claude.accounts!.A, fallbackModelMap: { opus: "sonnet" } } };
    const cfg = { ...config, engines: { ...config.engines, claude: { ...claude, accounts } } } as HundredfoldConfig;
    const worker = employee({ fallback: [{ engine: "claude", profile: "B" }, { engine: "claude", profile: "C" }] });
    // B and C each serve a turn and are limited on the next.
    const { engines, calls } = scripted((_call, n) => (n > 2 ? limited() : answer("served")));
    const id = newSession();
    await handleRateLimit({ ...limitedTurn(id, worker, engines).opts, config: cfg });
    await handleRateLimit({ ...limitedTurn(id, worker, engines).opts, config: cfg });
    // The third turn has nowhere left to go, and waits for the chat's own target.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const third = limitedTurn(id, worker, engines);
    const outcome = handleRateLimit({ ...third.opts, config: cfg });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map(who)).toEqual(["B/sonnet", "C/sonnet"]);
    expect(third.seen.waiting[0]!.exhausted!.tried).toEqual(["claude \u00b7 B \u00b7 sonnet", "claude \u00b7 C \u00b7 sonnet"]);
    reg.updateSession(id, { status: "idle" } as never);
    await vi.advanceTimersByTimeAsync(10_000);
    await outcome;
  });
});
