import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { HundredfoldConfig } from "../../shared/types.js";
import { baseConfig, call, home, loadApi, registry, resetFallbackFixture, setConfig, unloadApi } from "./session-fallback-api-harness.js";

/**
 * Fallback chains over HTTP: GET /api/fallback-chains, an employee's `fallback` through the org PATCH,
 * the loader's refusal through PUT /api/config, and the `fallback.chain` on a session.
 */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));

beforeAll(loadApi);
afterAll(unloadApi);
beforeEach(() => {
  resetFallbackFixture();
  setConfig(chainConfig());
  writeEmployee(undefined);
});

const DIR_A = "/srv/operator/.claude-a";
const DIR_B = "/srv/operator/.claude-b";
const WORKER_FILE = path.join(home, "org", "a-worker.yaml");

/** claude/A/opus → claude/B/sonnet → opencode/X → opencode/Y, on the default chain. */
function chainConfig(fallback: unknown[] = [
  { engine: "claude", profile: "A", model: "opus" },
  { engine: "claude", profile: "B", model: "sonnet" },
  { engine: "opencode", model: "openrouter/x" },
  { engine: "opencode", model: "opencode-go/y" },
]): HundredfoldConfig {
  return {
    ...baseConfig,
    engines: {
      ...baseConfig.engines,
      claude: { bin: "claude", model: "opus", accounts: { A: { configDir: DIR_A }, B: { configDir: DIR_B } }, fallback },
      opencode: { bin: "opencode", model: "opencode/big-pickle" },
    },
    models: {
      ...baseConfig.models,
      claude: { default: "opus", models: [{ id: "opus" }, { id: "sonnet" }] },
    },
  } as unknown as HundredfoldConfig;
}

function writeEmployee(fallback: unknown): void {
  const base = { name: "a-worker", displayName: "A Worker", department: "platform", rank: "employee", engine: "claude", model: "opus", persona: "Fallback mode fixture" };
  fs.writeFileSync(WORKER_FILE, yaml.dump(fallback === undefined ? base : { ...base, fallback }));
}

const workerYaml = () => yaml.load(fs.readFileSync(WORKER_FILE, "utf-8")) as Record<string, unknown>;
const subject = (body: any, kind: string, id: string) => body.subjects.find((s: any) => s.kind === kind && s.id === id);
const keys = (links: Array<{ key: string }>) => links.map((link) => link.key);

describe("GET /api/fallback-chains", () => {
  it("lists the declared profiles and every engine's and account's chain, effective in written order", async () => {
    const got = await call("GET", "/api/fallback-chains");
    expect(got.status).toBe(200);
    expect(got.body.profiles.map((p: any) => [p.name, p.configDir])).toEqual([["A", DIR_A], ["B", DIR_B]]);
    expect(got.body.subjects.map((s: any) => `${s.kind}:${s.id}`)).toEqual(expect.arrayContaining(["engine:claude", "engine:codex", "engine:opencode", "account:A", "account:B"]));
    const claude = subject(got.body, "engine", "claude");
    expect(keys(claude.effective)).toEqual(["claude|A|opus", "claude|B|sonnet", "opencode||openrouter/x", "opencode||opencode-go/y"]);
    expect(claude.effective.map((l: any) => l.label)).toEqual(["claude · A · opus", "claude · B · sonnet", "opencode · openrouter/x", "opencode · opencode-go/y"]);
    expect(claude.effective.map((l: any) => l.account)).toEqual([expect.stringMatching(/^claude:/), expect.stringMatching(/^claude:/), "opencode", "opencode"]);
    expect(claude).toMatchObject({ legacy: false, primary: { key: "claude||opus" } });
    expect(claude.configured).toHaveLength(4);
    expect(subject(got.body, "engine", "codex")).toMatchObject({ configured: null, effective: [] });
    expect(got.body.subjects.some((s: any) => s.kind === "employee")).toBe(false);
  });

  it("reports a legacy chain as written, flags it, and shows the expanded order", async () => {
    setConfig(chainConfig(["codex", "claude:A"]));
    const claude = subject((await call("GET", "/api/fallback-chains")).body, "engine", "claude");
    expect(claude.legacy).toBe(true);
    expect(claude.configured).toEqual([{ engine: "codex" }, { engine: "claude", profile: "A" }]);
    expect(keys(claude.effective)).toEqual(["codex||", "claude|A|opus"]);
  });

  it("carries each link as written beside the model it would run, so an editor never writes back a resolved model", async () => {
    setConfig(chainConfig(["claude:B", { engine: "codex" }]));
    const claude = subject((await call("GET", "/api/fallback-chains")).body, "engine", "claude");
    expect(claude.effective.map((l: any) => [l.key, l.written])).toEqual([["claude|B|opus", { engine: "claude", profile: "B" }], ["codex||", { engine: "codex" }]]);
    expect(claude.primary.written).toEqual({ engine: "claude", model: "opus" });

    setConfig(chainConfig([{ engine: "claude", profile: "B" }, { engine: "codex" }]));
    fs.writeFileSync(WORKER_FILE, yaml.dump({ name: "a-worker", displayName: "A Worker", department: "platform", rank: "employee", engine: "claude", model: "sonnet", persona: "Fallback mode fixture" }));
    const { refreshOrg } = await import("../org-registry.js");
    refreshOrg(chainConfig([{ engine: "claude", profile: "B" }, { engine: "codex" }]));
    const sonnet = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(sonnet.effective[0]).toMatchObject({ key: "claude|B|sonnet", model: "sonnet", written: { engine: "claude", profile: "B" } });
    expect(sonnet.effective[0].written).not.toHaveProperty("model");
  });

  it("reports a repeated target as the chain's problems, and lists it once in the effective chain", async () => {
    setConfig(chainConfig([{ engine: "codex", model: "gpt-mapped" }, "grok", { engine: "codex", model: "gpt-mapped" }]));
    const claude = subject((await call("GET", "/api/fallback-chains")).body, "engine", "claude");
    expect(claude.problems).toEqual(["engines.claude.fallback[2] duplicates engines.claude.fallback[0] (codex · gpt-mapped): a chain tries each target once, so list it once"]);
    expect(keys(claude.effective)).toEqual(["codex||gpt-mapped", "grok||"]);
    expect(subject((await call("GET", "/api/fallback-chains")).body, "engine", "codex")).not.toHaveProperty("problems");
  });

  it("an agent chain overrides it, here and in the session view", async () => {
    const before = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(before).toMatchObject({ configured: null, primary: { key: "claude||opus" }, source: "engine", sourceId: "claude" });
    expect(keys(before.effective)).toHaveLength(4);

    const patch = await call("PATCH", "/api/org/employees/a-worker", { fallback: [{ engine: "claude", profile: "B", model: "sonnet" }] });
    expect(patch.status).toBe(200);
    expect(workerYaml().fallback).toEqual([{ engine: "claude", profile: "B", model: "sonnet" }]);

    const after = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(after).toMatchObject({ source: "employee" });
    expect(after).not.toHaveProperty("sourceId");
    expect(after.configured).toEqual([{ engine: "claude", profile: "B", model: "sonnet" }]);
    expect(keys(after.effective)).toEqual(["claude|B|sonnet"]);

    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:chain-employee", model: "opus", employee: "a-worker" });
    const view = (await call("GET", `/api/sessions/${session.id}`)).body.fallback.chain;
    expect(view.source).toBe("employee");
    expect(keys(view.links)).toEqual(["claude||opus", "claude|B|sonnet"]);
  });

  it("shows why a chain written in the agent's YAML was ignored, and drops it once a valid one is saved", async () => {
    writeEmployee([{ engine: "claude", profile: "nobody" }]);
    const { refreshOrg } = await import("../org-registry.js");
    refreshOrg(chainConfig());
    const ignored = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(ignored.configured).toBeNull();
    expect(ignored.problems).toEqual(['fallback[0]: profile "nobody" names no account under engines.claude.accounts']);
    expect(keys(ignored.effective)).toHaveLength(4);

    await call("PATCH", "/api/org/employees/a-worker", { fallback: [{ engine: "codex" }] });
    const fixed = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(fixed).not.toHaveProperty("problems");
    expect(keys(fixed.effective)).toEqual(["codex||"]);
  });

  it("keeps a repeated target in the agent's YAML, lists it once and reports it", async () => {
    writeEmployee([{ engine: "codex", model: "gpt-mapped" }, { engine: "codex", model: "gpt-mapped" }]);
    const { refreshOrg } = await import("../org-registry.js");
    refreshOrg(chainConfig());
    const twice = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(twice.configured).toHaveLength(2);
    expect(twice.problems).toEqual(["fallback[1] duplicates fallback[0] (codex · gpt-mapped): a chain tries each target once, so list it once"]);
    expect(keys(twice.effective)).toEqual(["codex||gpt-mapped"]);
  });

  it("says where an inherited chain comes from: a declared account's own chain (even empty), and none for an undeclared profile", async () => {
    const accountWorker = { name: "a-worker", displayName: "A Worker", department: "platform", rank: "employee", engine: "claude", model: "opus", persona: "Fallback mode fixture", claudeConfigDir: DIR_A };
    fs.writeFileSync(WORKER_FILE, yaml.dump(accountWorker));
    const { refreshOrg } = await import("../org-registry.js");
    refreshOrg(chainConfig());
    const onAccount = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(onAccount).toMatchObject({ source: "account", sourceId: "A", configured: null, effective: [] });

    fs.writeFileSync(WORKER_FILE, yaml.dump({ ...accountWorker, claudeConfigDir: "/srv/operator/.claude-undeclared" }));
    refreshOrg(chainConfig());
    const undeclared = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(undeclared).toMatchObject({ source: "none", configured: null, effective: [] });
    expect(undeclared).not.toHaveProperty("sourceId");
  });

  it("answers 404 for an agent that does not exist", async () => {
    expect((await call("GET", "/api/fallback-chains?employee=nobody")).status).toBe(404);
  });
});

describe("PATCH /api/org/employees/:name with fallback", () => {
  it("null removes it so the agent inherits, and [] writes no fallback", async () => {
    writeEmployee([{ engine: "codex" }]);
    expect((await call("PATCH", "/api/org/employees/a-worker", { fallback: [] })).status).toBe(200);
    expect(workerYaml().fallback).toEqual([]);
    const none = subject((await call("GET", "/api/fallback-chains?employee=a-worker")).body, "employee", "a-worker");
    expect(none).toMatchObject({ configured: [], effective: [] });

    expect((await call("PATCH", "/api/org/employees/a-worker", { fallback: null })).status).toBe(200);
    expect(workerYaml()).not.toHaveProperty("fallback");
  });

  it("refuses a duplicate target with the wire module's sentence, and writes nothing", async () => {
    const dup = [{ engine: "codex", model: "gpt-mapped" }, { engine: "codex", model: "gpt-mapped" }];
    const got = await call("PATCH", "/api/org/employees/a-worker", { fallback: dup });
    expect(got.status).toBe(400);
    expect(got.body.error).toBe("fallback[1] duplicates fallback[0] (codex · gpt-mapped): a chain tries each target once, so list it once");
    expect(workerYaml()).not.toHaveProperty("fallback");
  });

  it("refuses a link with no model on the agent's own engine, which is its own target", async () => {
    const got = await call("PATCH", "/api/org/employees/a-worker", { fallback: [{ engine: "claude" }] });
    expect(got.status).toBe(400);
    expect(got.body.error).toContain("is the target this chain falls back from");
    expect(workerYaml()).not.toHaveProperty("fallback");
  });

  it("refuses an engine or model change that would leave the stored chain naming the agent's own target", async () => {
    writeEmployee([{ engine: "codex", model: "gpt-mapped" }]);
    const refused = await call("PATCH", "/api/org/employees/a-worker", { engine: "codex", model: "gpt-mapped" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("the engine or model change leaves the agent's fallback invalid");
    expect(workerYaml()).toMatchObject({ engine: "claude", fallback: [{ engine: "codex", model: "gpt-mapped" }] });
    // Sending the chain with it, or an unrelated change, is fine.
    expect((await call("PATCH", "/api/org/employees/a-worker", { engine: "codex", model: "gpt-mapped", fallback: null })).status).toBe(200);
    expect((await call("PATCH", "/api/org/employees/a-worker", { displayName: "Renamed" })).status).toBe(200);
  });

  it("refuses the agent's own target, an unknown engine or profile, a string entry and a non-list", async () => {
    const refuse = async (fallback: unknown) => (await call("PATCH", "/api/org/employees/a-worker", { fallback })).body.error as string;
    expect(await refuse([{ engine: "claude", model: "opus" }])).toContain("is the target this chain falls back from");
    expect(await refuse([{ engine: "gemini" }])).toContain('"gemini" is not a known engine');
    expect(await refuse([{ engine: "claude", profile: "ghost" }])).toContain('profile "ghost" names no account');
    expect(await refuse(["codex"])).toContain("must be a mapping with engine, profile and model");
    expect(await refuse("codex")).toBe("fallback must be a list of fallback targets");
  });
});

describe("PUT /api/config", () => {
  it("refuses a duplicate target with the wire module's sentence", async () => {
    const put = await call("PUT", "/api/config", { engines: { claude: { fallback: [{ engine: "codex" }, "codex"] } } });
    expect(put.status).toBe(400);
    expect(put.body.error).toContain("engines.claude.fallback[1] duplicates engines.claude.fallback[0] (codex)");
  });

  it.each([
    ["a legacy string", ["codex", "codex"]],
    ["a mapping", [{ engine: "codex", model: "gpt-mapped" }, { engine: "codex", model: "gpt-mapped" }]],
  ])("lets an unrelated edit through a file whose chain repeats %s, leaves the repeat in the file and still reports it", async (_form, repeated) => {
    const file = path.join(home, "config.yaml");
    const written = { gateway: { port: 7798, host: "127.0.0.1" }, engines: { default: "claude", claude: { bin: "claude", model: "opus", fallback: repeated }, codex: { bin: "codex", model: "gpt-5.6-sol" } } };
    fs.writeFileSync(file, yaml.dump(written));
    setConfig(chainConfig(repeated));
    try {
      expect((await call("PUT", "/api/config", { portal: { portalName: "Renamed" } })).status).toBe(200);
      expect((yaml.load(fs.readFileSync(file, "utf-8")) as any).engines.claude.fallback).toEqual(repeated);
      const claude = subject((await call("GET", "/api/fallback-chains")).body, "engine", "claude");
      expect(claude.problems).toEqual([expect.stringContaining("engines.claude.fallback[1] duplicates engines.claude.fallback[0]")]);
      const touched = await call("PUT", "/api/config", { engines: { claude: { fallback: [...(repeated as unknown[]), "grok", "grok"] } } });
      expect(touched.status).toBe(400);
      expect(touched.body.error).toContain("duplicates");
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("writes exactly the chain it is sent over a stored object chain: no profile or model carried over from the link it replaces", async () => {
    const file = path.join(home, "config.yaml");
    const stored = [{ engine: "claude", profile: "A", model: "opus" }, { engine: "claude", profile: "B", model: "sonnet" }];
    const onDisk = () => (yaml.load(fs.readFileSync(file, "utf-8")) as any).engines.claude.fallback;
    fs.writeFileSync(file, yaml.dump({ gateway: { port: 7798, host: "127.0.0.1" }, engines: { default: "claude", claude: { bin: "claude", model: "opus", accounts: { A: { configDir: DIR_A }, B: { configDir: DIR_B } }, fallback: stored } } }));
    try {
      for (const chain of [
        [{ engine: "claude", model: "sonnet" }],
        [{ engine: "opencode", model: "opencode-go/x" }],
        [{ engine: "claude", profile: "A", model: "opus" }, { engine: "claude", profile: "B", model: "sonnet" }, { engine: "opencode", model: "openrouter/x" }, { engine: "opencode", model: "opencode-go/y" }],
        [{ engine: "claude", profile: "B" }, { engine: "claude", model: "sonnet" }],
      ]) {
        const put = await call("PUT", "/api/config", { engines: { claude: { fallback: chain } } });
        expect({ chain, status: put.status }).toEqual({ chain, status: 200 });
        expect(onDisk()).toEqual(chain);
      }
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("refuses an account chain naming the account itself", async () => {
    const put = await call("PUT", "/api/config", { engines: { claude: { accounts: { A: { configDir: DIR_A, fallback: [{ engine: "claude", profile: "A" }] } } } } });
    expect(put.status).toBe(400);
    expect(put.body.error).toContain("is the target this chain falls back from");
  });
});

describe("GET /api/sessions/:id fallback.chain", () => {
  it("with no run sits at position 0, with the first usable link next", async () => {
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:chain-idle", model: "opus" });
    const chain = (await call("GET", `/api/sessions/${session.id}`)).body.fallback.chain;
    expect(chain).toMatchObject({ source: "engine", position: 0, servedBy: null, next: "claude|A|opus", hops: [] });
    expect(keys(chain.links)).toEqual(["claude||opus", "claude|A|opus", "claude|B|sonnet", "opencode||openrouter/x", "opencode||opencode-go/y"]);
  });

  it("reads the run, the hops and the target that served the last turn from the session", async () => {
    const hop = { at: "2026-10-19T10:00:00.000Z", from: "claude||opus", to: "claude|A|opus", fromLabel: "claude · opus", toLabel: "claude · A · opus", reason: "rate-limit" };
    const session = registry.createSession({
      engine: "claude", source: "web", sourceRef: "web:chain-run", model: "opus",
      transportMeta: {
        fallbackRun: { source: "engine", position: 1, tried: ["claude||opus", "claude|A|opus"], startedAt: hop.at },
        fallbackHops: [hop, { garbage: true }],
        fallbackServedBy: { key: "claude|A|opus", label: "claude · A · opus", at: hop.at },
      },
    });
    const chain = (await call("GET", `/api/sessions/${session.id}`)).body.fallback.chain;
    expect(chain).toMatchObject({ position: 1, servedBy: "claude|A|opus", next: "claude|B|sonnet" });
    expect(chain.hops).toEqual([hop]);
  });
});
