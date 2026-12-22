import fs, { readFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import yaml from "js-yaml";
import { ENGINE_NAMES, engineBinaries, type EngineName } from "../../shared/models.js";
import { defaultSetupEngine, engineSignedIn, replaceMissingEngine, reportEngines, retargetStockAgent } from "../setup-engines.js";

// The shared setup stubs this module for every other suite.
vi.unmock("../../engines/claude-sign-in.js");

const STOCK_AGENT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "template", "org", "general", "assistant.yaml");

async function run(installedBins: string[], opts: { version?: string | null; signedIn?: boolean } = {}) {
  const lines: string[] = [];
  const say = (kind: string) => (message: string) => { lines.push(`${kind} ${message}`); };
  const engines = await reportEngines(
    { whichBin: (bin) => (installedBins.includes(bin) ? `/bin/${bin}` : null), version: () => (opts.version === undefined ? "1.2.3" : opts.version), signedIn: async () => opts.signedIn },
    { ok: say("ok"), warn: say("warn"), info: say("info") },
  );
  return { engines, text: lines.join("\n") };
}

describe("reportEngines", () => {
  it("finds every engine Hundredfold can run, not only some of them", async () => {
    const { engines } = await run(Object.values(engineBinaries()));
    expect(engines).toEqual([...ENGINE_NAMES]);
  });

  it("does not claim there is no engine when opencode is the only one", async () => {
    const { engines, text } = await run(["opencode"]);
    expect(engines).toEqual(["opencode"]);
    expect(text).not.toContain("No AI engine CLI found");
    expect(text).toContain("opencode auth login");
  });

  it("gives an install command for each engine when there is none", async () => {
    const { engines, text } = await run([]);
    expect(engines).toEqual([]);
    expect(text).toContain("No AI engine CLI found");
    expect(text).toContain("npm install -g @anthropic-ai/claude-code");
    for (const name of ENGINE_NAMES) expect(text).toContain(`info ${name}: `);
  });

  it("warns about an engine whose version probe fails, and still counts it as installed", async () => {
    const { engines, text } = await run(["codex"], { version: null });
    expect(engines).toEqual(["codex"]);
    expect(text).toContain("warn codex: found at /bin/codex");
  });

  it("says how to sign in to an engine that is signed out, and nothing about one that is signed in", async () => {
    expect((await run(["claude"], { signedIn: false })).text).toMatch(/warn claude: installed but not signed in.*claude auth login/);
    expect((await run(["claude"], { signedIn: true })).text).not.toMatch(/sign/);
  });
});

describe("defaultSetupEngine", () => {
  it.each<[EngineName[], EngineName]>([
    [["codex", "claude"], "claude"],
    [["codex", "opencode"], "codex"],
    [["opencode"], "opencode"],
    [[], "claude"],
  ])("for %j is %s", (installed, expected) => {
    expect(defaultSetupEngine(installed)).toBe(expected);
  });
});

describe("retargetStockAgent", () => {
  const shipped = readFileSync(STOCK_AGENT, "utf-8");

  it("moves the shipped agent to the home's engine and drops the Claude model", () => {
    const before = yaml.load(shipped) as Record<string, unknown>;
    const { model, ...rest } = before;
    expect(model).toBeDefined();
    expect(yaml.load(retargetStockAgent(shipped, "opencode"))).toEqual({ ...rest, engine: "opencode" });
  });

  it("leaves it alone on a Claude home", () => {
    expect(retargetStockAgent(shipped, "claude")).toBe(shipped);
  });
});

describe.skipIf(process.platform === "win32")("engineSignedIn", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("does not take a key a session never gets for a sign-in", async () => {
    const dir = fs.mkdtempSync(join(os.tmpdir(), "hundredfold-setup-signed-in-"));
    try {
      const bin = join(dir, "claude");
      fs.writeFileSync(bin, `#!/bin/sh\nif [ -n "$ANTHROPIC_API_KEY" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; fi\n`, { mode: 0o755 });
      vi.stubEnv("ANTHROPIC_API_KEY", "a-key-in-the-shell");
      expect(await engineSignedIn("claude", bin)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("replaceMissingEngine", () => {
  const shippedAgent = readFileSync(STOCK_AGENT, "utf-8");
  let dir = "";
  let configPath = "";
  let agentPath = "";
  beforeEach(() => {
    dir = fs.mkdtempSync(join(os.tmpdir(), "hundredfold-replace-engine-"));
    configPath = join(dir, "config.yaml");
    agentPath = join(dir, "assistant.yaml");
    fs.writeFileSync(agentPath, shippedAgent);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function rerun(engines: Record<string, unknown>, installed: EngineName[]) {
    fs.writeFileSync(configPath, `# mine\n${yaml.dump({ engines })}`);
    replaceMissingEngine({ configPath, agentPath, shippedAgent }, installed, { ok: () => {}, warn: () => {}, info: () => {} });
    const text = readFileSync(configPath, "utf-8");
    expect(text).toContain("# mine");
    return { engine: (yaml.load(text) as { engines: { default: string } }).engines.default, agent: yaml.load(readFileSync(agentPath, "utf-8")) as { engine: string; model?: string } };
  }

  it("moves a home set up with no engine, and its starter agent, to the one installed since", () => {
    const { engine, agent } = rerun({ default: "claude", claude: { bin: "claude" } }, ["opencode"]);
    expect(engine).toBe("opencode");
    expect(agent.engine).toBe("opencode");
    expect(agent.model).toBeUndefined();
  });

  it("moves the starter agent alone when the wizard already changed the default", () => {
    const { engine, agent } = rerun({ default: "codex" }, ["opencode", "codex"]);
    expect(engine).toBe("codex");
    expect(agent.engine).toBe("codex");
  });

  it.each<[string, Record<string, unknown>, EngineName[]]>([
    ["Claude is installed", { default: "claude" }, ["claude", "opencode"]],
    ["config.yaml gives Claude its own path", { default: "claude", claude: { bin: process.execPath } }, ["opencode"]],
    ["there is still no engine", { default: "claude" }, []],
  ])("changes nothing when %s", (_name, engines, installed) => {
    const { engine, agent } = rerun(engines, installed);
    expect(engine).toBe("claude");
    expect(agent).toMatchObject({ engine: "claude", model: "sonnet" });
  });

  it("leaves an agent whose engine or model the user chose", () => {
    fs.writeFileSync(agentPath, shippedAgent.replace("model: sonnet", "model: opus"));
    expect(rerun({ default: "claude" }, ["opencode"]).agent).toMatchObject({ engine: "claude", model: "opus" });
  });
});
