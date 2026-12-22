import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLAUDE_ALIAS_IDS,
  CLAUDE_EFFORT_LEVELS,
  ClaudeCatalogReadError,
  claudeFallbackCandidates,
  discoverClaudeModels,
  knownClaudeModels,
  applyClaudeContextWindows,
  parseClaudeCliModels,
  parseClaudeEffortLevels,
} from "../claude-models.js";
import { CLI_INITIALIZE_MODELS, CLI_SIGNED_IN_ACCOUNT, CLI_SIGNED_OUT_ACCOUNT } from "./helpers/claude-cli-fixtures.js";
import { installFakeClaude, removeFakeClaude, type FakeClaude } from "./helpers/fake-claude-cli.js";

const CLI_REPLY = { models: CLI_INITIALIZE_MODELS };

describe("knownClaudeModels", () => {
  it("uses Claude Code aliases as the no-refresh fallback", () => {
    const known = knownClaudeModels();
    expect(known.defaultModel).toBe("opus");
    expect(known.models.map((m) => m.id)).toEqual([...CLAUDE_ALIAS_IDS]);
    expect(known.models.map((m) => m.label)).toEqual(["Opus (Latest)", "Sonnet (Latest)", "Fable (Latest)", "Haiku (Latest)"]);
    expect(known.models[0].effortLevels).toEqual(CLAUDE_EFFORT_LEVELS);
  });
});

describe("parseClaudeCliModels", () => {
  const parsed = parseClaudeCliModels(CLI_REPLY);

  it("puts the family aliases first, labelled with what the CLI says each resolves to", () => {
    expect(parsed.defaultModel).toBe("opus");
    expect(parsed.models.slice(0, 4).map((m) => [m.id, m.label])).toEqual([
      ["opus", "Opus 5.5"],
      ["sonnet", "Sonnet 5.5"],
      ["fable", "Fable 5.2"],
      ["haiku", "Haiku 5.5"],
    ]);
  });

  it("skips the CLI's own `default` entry", () => {
    expect(parsed.models.map((m) => m.id)).not.toContain("default");
    expect(parsed.models.map((m) => m.label)).not.toContain("Default (recommended)");
  });

  it("lists every concrete model after the aliases, the aliases' own targets included, newest first", () => {
    expect(parsed.models.slice(4).map((m) => m.id)).toEqual([
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-fable-5-2",
      "claude-fable-5-1",
      "claude-sonnet-5",
      "claude-opus-5",
      "claude-fable-5",
      "claude-opus-4-8",
      "claude-opus-4-7",
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001",
    ]);
    // No concrete id twice, no id that is not a model id.
    const ids = parsed.models.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids.slice(4)) expect(id).toMatch(/^claude-/);
  });

  it("orders versions numerically within a family: 4.10 above 4.9, 5 above 4.8, 5.5 above 5", () => {
    const reply = { models: ["claude-opus-4-9", "claude-opus-4-10", "claude-opus-5", "claude-opus-5-5", "claude-opus-4-8-20260101"]
      .map((id) => ({ value: id, resolvedModel: id, displayName: id, supportsEffort: true })) };
    expect(parseClaudeCliModels(reply).models.slice(4).map((m) => m.id)).toEqual([
      "claude-opus-5-5", "claude-opus-5", "claude-opus-4-10", "claude-opus-4-9", "claude-opus-4-8-20260101",
    ]);
  });

  it("takes each model's effort levels from the CLI, and says when a model takes none", () => {
    expect(parsed.models.find((m) => m.id === "opus")).toMatchObject({ supportsEffort: true, effortLevels: ["low", "medium", "high", "xhigh", "max"] });
    expect(parsed.models.find((m) => m.id === "claude-sonnet-4-6")).toMatchObject({ supportsEffort: true, effortLevels: ["low", "medium", "high", "max"] });
    expect(parsed.models.find((m) => m.id === "claude-haiku-4-5-20251001")).toMatchObject({ supportsEffort: false, effortLevels: [] });
  });

  it("falls back to the help text's effort list when the CLI says a model takes effort but not which levels", () => {
    const reply = { models: [{ value: "opus", resolvedModel: "claude-opus-6", displayName: "Opus 6", supportsEffort: true }] };
    const out = parseClaudeCliModels(reply, { effortLevels: ["low", "high", "ultra"] });
    expect(out.models.find((m) => m.id === "opus")?.effortLevels).toEqual(["low", "high", "ultra"]);
    expect(parseClaudeCliModels(reply).models.find((m) => m.id === "claude-opus-6")?.effortLevels).toEqual(CLAUDE_EFFORT_LEVELS);
  });

  it("states no context window: the CLI gives none, and none is invented", () => {
    expect(parsed.models.every((m) => m.contextWindow === undefined)).toBe(true);
  });

  it("takes a window only from what a session on that model reported, an alias taking its target's", () => {
    const windows = new Map([["claude-opus-5-5", 1_000_000], ["claude-sonnet-4-6", 200_000], ["haiku", 64_000]]);
    const out = parseClaudeCliModels(CLI_REPLY, { contextWindows: windows });
    const windowOf = (id: string) => out.models.find((m) => m.id === id)?.contextWindow;
    expect(windowOf("opus")).toBe(1_000_000);
    expect(windowOf("claude-opus-5-5")).toBe(1_000_000);
    expect(windowOf("claude-sonnet-4-6")).toBe(200_000);
    expect(windowOf("haiku")).toBe(64_000);
    expect(windowOf("sonnet")).toBeUndefined();
    expect(windowOf("claude-opus-4-8")).toBeUndefined();
  });

  it("records what each alias resolved to, so a window learned later can be applied to it", () => {
    const parsed = parseClaudeCliModels(CLI_REPLY);
    const windowOf = (id: string) => applyClaudeContextWindows(parsed, new Map([["claude-opus-5-5", 1_000_000]])).find((m) => m.id === id)?.contextWindow;
    expect(parsed.aliasTargets?.opus).toBe("claude-opus-5-5");
    expect(windowOf("opus")).toBe(1_000_000);
    expect(windowOf("sonnet")).toBeUndefined();
  });

  it("gives an alias its target's window before one reported under the alias, and records a target of any provider", () => {
    const parsed = parseClaudeCliModels({ models: [{ value: "opus", resolvedModel: "provider.opus-v5", displayName: "Opus" }] });
    expect(parsed.aliasTargets?.opus).toBe("provider.opus-v5");
    const windows = new Map([["opus", 200_000], ["provider.opus-v5", 1_000_000]]);
    expect(applyClaudeContextWindows(parsed, windows).find((m) => m.id === "opus")?.contextWindow).toBe(1_000_000);
    expect(applyClaudeContextWindows(parsed, new Map([["opus", 200_000]])).find((m) => m.id === "opus")?.contextWindow).toBe(200_000);
  });

  it("keeps the offline entry for a family the CLI does not list", () => {
    const out = parseClaudeCliModels({ models: CLI_INITIALIZE_MODELS.filter((m) => m.value !== "fable") });
    expect(out.models.find((m) => m.id === "fable")).toEqual(knownClaudeModels().models.find((m) => m.id === "fable"));
    expect(out.models.slice(0, 4).map((m) => m.id)).toEqual([...CLAUDE_ALIAS_IDS]);
  });

  it("ignores entries it does not understand, and is the offline catalogue for a reply with no model list", () => {
    const odd = parseClaudeCliModels({ models: [null, "x", 3, { value: 7 }, { value: "opusplan", resolvedModel: "claude-opus-5-5", displayName: "Opus Plan" }, { value: "gpt-5" }] });
    expect(odd.models.map((m) => m.id)).toEqual([...CLAUDE_ALIAS_IDS]);
    for (const reply of [undefined, null, {}, { models: "no" }, []]) {
      expect(parseClaudeCliModels(reply).models).toEqual(knownClaudeModels().models);
    }
  });

  it("is a catalogue the fallback chain works on: older same-family model, then the alias", () => {
    expect(claudeFallbackCandidates(parsed.models, "claude-sonnet-5-5")).toEqual(["claude-sonnet-5", "claude-sonnet-4-6", "sonnet"]);
    expect(claudeFallbackCandidates(parsed.models, "claude-haiku-5-5")).toEqual(["claude-haiku-4-5-20251001", "haiku"]);
    expect(claudeFallbackCandidates(parsed.models, "claude-opus-5")).toEqual(["claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "opus"]);
    expect(claudeFallbackCandidates(parsed.models, "sonnet")).toEqual([]);
  });
});

describe("parseClaudeEffortLevels", () => {
  it("parses the read-only effort list from Claude Code help", () => {
    expect(parseClaudeEffortLevels(`
      --effort <level>                      Effort level for the current session
                                            (low, medium, high, xhigh, max)
      --model <model>                       Model for the current session.
    `)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });
});

/** The CLI is a stand-in script (helpers/fake-claude-cli.ts): a shebang cannot run on Windows. */
describe.skipIf(process.platform === "win32")("discoverClaudeModels, against a stand-in CLI", () => {
  let fake: FakeClaude;
  beforeAll(() => { fake = installFakeClaude(); });
  afterAll(() => removeFakeClaude(fake));

  const discover = (timeoutMs?: number) => discoverClaudeModels({ bin: fake.bin, env: { PATH: process.env.PATH }, timeoutMs });

  it("reads the catalogue from the CLI's initialize reply, and says the CLI is signed in", async () => {
    fake.set({ control: { initialize: { ...CLI_REPLY, account: CLI_SIGNED_IN_ACCOUNT, commands: [{ name: "compact" }] } } });
    fake.reset();

    const found = await discover();

    expect(found.authenticated).toBe(true);
    expect(found.models.slice(0, 4).map((m) => m.id)).toEqual([...CLAUDE_ALIAS_IDS]);
    expect(found.models.map((m) => m.id)).toContain("claude-opus-4-8");
    const [launch] = fake.launches();
    expect(launch!.request).toMatchObject({ type: "control_request", request: { subtype: "initialize" } });
  });

  it("says the CLI is not signed in when it lists only aliases and no account", async () => {
    fake.set({ control: { initialize: { models: CLI_INITIALIZE_MODELS.slice(0, 5), account: CLI_SIGNED_OUT_ACCOUNT } } });
    const found = await discover();
    expect(found.authenticated).toBe(false);
    expect(found.models.map((m) => m.id).slice(0, 4)).toEqual([...CLAUDE_ALIAS_IDS]);
  });

  it("returns no models, not the offline ones, when the reply lists none", async () => {
    fake.set({ control: { initialize: { models: [], account: CLI_SIGNED_IN_ACCOUNT } } });
    expect(await discover()).toEqual({ models: [] });
    fake.set({ control: { initialize: { account: CLI_SIGNED_IN_ACCOUNT } } });
    expect(await discover()).toEqual({ models: [] });
  });

  it("throws a plain reason, never CLI output, when the CLI cannot answer", async () => {
    fake.set({ behaviour: "exit1" });
    await expect(discover()).rejects.toThrow(ClaudeCatalogReadError);
    await expect(discover()).rejects.toThrow("the Claude CLI did not list its models (exited)");
    fake.set({ failing: ["initialize"] });
    await expect(discover()).rejects.toThrow("(error)");
    fake.set({ behaviour: "hang" });
    await expect(discover(300)).rejects.toThrow("(timeout)");
    await expect(discoverClaudeModels({ bin: `${fake.bin}-missing`, env: { PATH: process.env.PATH } })).rejects.toThrow("(unavailable)");
  });
});
