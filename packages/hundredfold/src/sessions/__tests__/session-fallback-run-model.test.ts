import { describe, expect, it } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";
import {
  answer, catalogue, config, employee, handleRateLimit, limited, limitedTurn, newSession, reg, scripted, useWalkHarness, who,
} from "./fallback-walk-harness.js";

/** The chat's fallback preview and chain list name the model a move would run: each case shows the view, then makes the move. */

const { sessionFallbackView } = await import("../session-fallback.js");
const { getModelRegistry } = await import("../../shared/models.js");

useWalkHarness();

type Worker = ReturnType<typeof employee>;

function listModels(): void {
  const entry = (...ids: string[]) => ({ available: true, defaultModel: ids[0], models: ids.map((id) => ({ id })) });
  catalogue.value = {
    claude: entry("opus", "sonnet"), codex: entry("gpt"),
    opencode: entry("opencode-go/glm", "go-b/glm", "p/default"),
  };
}

function view(cfg: HundredfoldConfig, id: string, worker: Worker) {
  return sessionFallbackView(cfg, getModelRegistry(cfg), reg.getSession(id)!, worker);
}

/** Account A, the chat's own, maps `opus` to `sonnet`. */
function mappedOnA(): HundredfoldConfig {
  const { claude } = config.engines;
  const accounts = { ...claude.accounts, A: { ...claude.accounts!.A, fallbackModelMap: { opus: "sonnet" } } };
  return { ...config, engines: { ...config.engines, claude: { ...claude, accounts } } } as HundredfoldConfig;
}

describe("a Codex chat standing on a Claude account", () => {
  it.each([
    { kind: "the model it is running there", map: undefined, first: "opus" },
    { kind: "the model its own map gave it", map: { gpt: "sonnet" }, first: "sonnet" },
  ])("previews $kind on the next account, as the move runs it", async ({ map, first }) => {
    listModels();
    const cfg = { ...config, engines: { ...config.engines, codex: { ...config.engines.codex, ...(map ? { fallbackModelMap: map } : {}) } } } as HundredfoldConfig;
    const worker = employee({ engine: "codex", fallback: [{ engine: "claude", profile: "B" }, { engine: "claude", profile: "C" }] });
    const { engines, calls } = scripted(() => answer("served"));
    const id = newSession({ ref: "web:codex-on-claude", engine: "codex", model: "gpt" });
    await handleRateLimit({ ...limitedTurn(id, worker, engines).opts, config: cfg });
    // A move onto a link that names no model leaves the chat on the engine's configured one, or the mapped one.
    reg.updateSession(id, { model: first } as never);

    const shown = view(cfg, id, worker);
    expect(shown.target).toMatchObject({ model: first, label: `claude:C \u00b7 ${first}` });
    expect(shown.chain.links.map((link) => link.label).slice(1)).toEqual([`claude \u00b7 B \u00b7 ${first}`, `claude \u00b7 C \u00b7 ${first}`]);

    await handleRateLimit({ ...limitedTurn(id, worker, engines).opts, config: cfg });
    expect(who(calls.at(-1)!)).toBe(`C/${first}`);
  });
});

describe("a chat whose account maps its model", () => {
  const chain = [{ engine: "claude", profile: "B" }, { engine: "claude", profile: "C" }];

  it("lists each account link with the mapped model, which the preview names and the move runs", async () => {
    listModels();
    const cfg = mappedOnA();
    const worker = employee({ fallback: chain });
    const { engines, calls } = scripted(() => answer("served"));
    const id = newSession();

    const before = view(cfg, id, worker);
    expect(before.target).toMatchObject({ model: "sonnet", label: "claude:B \u00b7 sonnet" });
    expect(before.chain.links.slice(1).map((link) => [link.model, link.label])).toEqual([["sonnet", "claude \u00b7 B \u00b7 sonnet"], ["sonnet", "claude \u00b7 C \u00b7 sonnet"]]);
    // The chat's own target keeps its own model, and the keys stay as the walk records them.
    expect(before.chain.links.map((link) => link.label)[0]).toBe("claude \u00b7 A \u00b7 opus");
    expect(before.chain.next).toBe("claude|B|opus");

    await handleRateLimit({ ...limitedTurn(id, worker, engines).opts, config: cfg });
    expect(calls.map(who)).toEqual(["B/sonnet"]);
    const after = view(cfg, id, worker);
    expect(after.chain.links.map((link) => link.label)).toEqual(["claude \u00b7 A \u00b7 opus", "claude \u00b7 B \u00b7 sonnet", "claude \u00b7 C \u00b7 sonnet"]);
  });
});

describe("a chain edited so the link the chat stands on is gone", () => {
  it("does not list the running model on the link that took its place", async () => {
    listModels();
    const cfg = mappedOnA();
    const chain = [{ engine: "claude", profile: "B", model: "opus" }, { engine: "claude", profile: "C" }];
    const { engines } = scripted(() => answer("served"));
    const id = newSession();
    await handleRateLimit({ ...limitedTurn(id, employee({ fallback: chain }), engines).opts, config: cfg });
    expect(reg.getSession(id)!.model).toBe("opus");

    const edited = view(cfg, id, employee({ fallback: chain.slice(1) }));
    expect(edited.chain.links.map((link) => link.label)).toEqual(["claude \u00b7 A \u00b7 opus", "claude \u00b7 C \u00b7 sonnet"]);
  });
});

describe("a member of an opencode account group", () => {
  it("is previewed and listed with the member's model, which the move runs", async () => {
    listModels();
    const accounts = { "go-b": { provider: "go-b", base: "opencode-go", keyEnv: "GO_B_KEY" } };
    const opencode = { bin: "opencode", model: "p/default", accounts };
    const cfg = { ...config, engines: { ...config.engines, opencode } } as unknown as HundredfoldConfig;
    const worker = employee({ engine: "opencode", model: "opencode-go/glm", fallback: [{ group: [{ engine: "opencode", profile: "go-b" }] }] });
    const { engines, calls } = scripted((_call, n) => (n === 1 ? answer("served") : limited()));
    const id = newSession({ ref: "web:oc-group", engine: "opencode", model: "opencode-go/glm" });

    const shown = view(cfg, id, worker);
    expect(shown.target).toEqual({ engine: "opencode", model: "go-b/glm", label: "go-b/glm" });
    expect(shown.chain.links[1]).toMatchObject({ model: "go-b/glm" });

    await handleRateLimit({ ...limitedTurn(id, worker, engines).opts, config: cfg });
    expect(calls.map((call) => call.model)).toEqual(["go-b/glm"]);
  });
});
