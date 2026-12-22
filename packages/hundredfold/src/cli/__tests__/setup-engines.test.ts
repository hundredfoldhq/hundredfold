import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import yaml from "js-yaml";
import { ENGINE_NAMES, engineBinaries, type EngineName } from "../../shared/models.js";
import { defaultSetupEngine, reportEngines, retargetStockAgent } from "../setup-engines.js";

const STOCK_AGENT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "template", "org", "general", "assistant.yaml");

function run(installedBins: string[], version: (bin: string) => string | null = () => "1.2.3") {
  const lines: string[] = [];
  const say = (kind: string) => (message: string) => { lines.push(`${kind} ${message}`); };
  const engines = reportEngines(
    { whichBin: (bin) => (installedBins.includes(bin) ? `/bin/${bin}` : null), version },
    { ok: say("ok"), warn: say("warn"), info: say("info") },
  );
  return { engines, text: lines.join("\n") };
}

describe("reportEngines", () => {
  it("finds every engine Hundredfold can run, not only some of them", () => {
    const { engines } = run(Object.values(engineBinaries()));
    expect(engines).toEqual([...ENGINE_NAMES]);
  });

  it("does not claim there is no engine when opencode is the only one", () => {
    const { engines, text } = run(["opencode"]);
    expect(engines).toEqual(["opencode"]);
    expect(text).not.toContain("No AI engine CLI found");
    expect(text).toContain("opencode auth login");
  });

  it("gives an install command for each engine when there is none", () => {
    const { engines, text } = run([]);
    expect(engines).toEqual([]);
    expect(text).toContain("No AI engine CLI found");
    expect(text).toContain("npm install -g @anthropic-ai/claude-code");
    for (const name of ENGINE_NAMES) expect(text).toContain(`info ${name}: `);
  });

  it("warns about an engine whose version probe fails, and still counts it as installed", () => {
    const { engines, text } = run(["codex"], () => null);
    expect(engines).toEqual(["codex"]);
    expect(text).toContain("warn codex: found at /bin/codex");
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
