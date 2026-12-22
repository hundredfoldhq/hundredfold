import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ResolvedMcpConfig } from "../../shared/types.js";
import type { OpencodeAccountStaging } from "../opencode-accounts.js";
import { OpencodeServerPool, ScopedServerRefusal, type OpencodeServer, type OpencodeServerSpec } from "../opencode-server.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { removeScopedOpencodeDirs, SCOPED_OPENCODE_BUILTIN_SKILLS } from "../opencode-scoped.js";
import { confinedScopedMcp } from "../opencode-scoped-session.js";
import { record } from "../opencode-v2-events.js";
import { v2Request } from "../opencode-v2-api.js";

/**
 * Live probe: a department-scoped opencode server, started through the gateway's own code path against a real
 * OpenCode 2 binary, in an isolated tmp setup. The "real" config home, home directory and ancestors of the stage directory
 * are planted with marker skills, instruction files, opencode.json files and MCP servers; the probe shows through the
 * server's API, and through what reaches the model, that only the stage's CLAUDE.md, the department's skills and the
 * confined MCP set loaded. A control server (not scoped) started from the same fixture shows the markers do load
 * without the confinement, so the probe is not vacuous.
 *
 * Skipped unless OPENCODE_SCOPED_LIVE=1:
 *
 *   OPENCODE_SCOPED_LIVE=1 OPENCODE2_BIN=/path/to/opencode-2.0.32 \
 *   pnpm exec vitest run src/engines/__tests__/opencode-scoped-live.test.ts
 */

const RUN = process.env.OPENCODE_SCOPED_LIVE === "1";
const BIN = process.env.OPENCODE2_BIN ?? "opencode";
const here = path.dirname(new URL(import.meta.url).pathname);
const MOCK = path.join(here, "opencode-v2-mock-upstream.mjs");
const MCP_STUB = path.join(here, "opencode-v2-mcp-stub.mjs");

const MARKERS = {
  stageInstructions: "STAGE_INSTRUCTIONS_MARKER",
  ancestorAgents: "ANCESTOR_AGENTS_MARKER",
  ancestorClaude: "ANCESTOR_CLAUDE_MARKER",
  globalAgents: "GLOBAL_AGENTS_MARKER",
  homeClaude: "HOME_CLAUDE_MARKER",
  homeAgents: "HOME_AGENTS_MARKER",
};
const SKILLS = { allowed: "allowed-skill", ancestorClaude: "ancestor-claude-skill", ancestorAgents: "ancestor-agents-skill", ancestorOpencode: "ancestor-opencode-skill", homeClaude: "home-claude-skill", homeAgents: "home-agents-skill", global: "global-skill" };

/** A line of what the probe saw, appended to OPENCODE_SCOPED_LIVE_LOG when it is set (vitest keeps the output of passing tests to itself). */
function note(line: string): void {
  console.log(line);
  if (process.env.OPENCODE_SCOPED_LIVE_LOG) fs.appendFileSync(process.env.OPENCODE_SCOPED_LIVE_LOG, `${line}\n`);
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" }, () => { s.destroy(); resolve(true); });
    s.on("error", () => resolve(false));
  });
}

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function skill(dir: string, name: string): void {
  write(path.join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: marker skill ${name}\n---\nbody ${name}\n`);
}

describe.skipIf(!RUN || process.platform === "win32")("a department-scoped opencode server, live", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scoped-opencode-live-")));
  const home = path.join(root, "home");
  const config = path.join(root, "config");
  const ancestor = path.join(root, "ancestor");
  const stage = path.join(ancestor, "stage");
  const mockLog = path.join(root, "mock.jsonl");
  const port = 9800 + Math.floor(Math.random() * 150);
  const saved: Record<string, string | undefined> = {};
  const sessions: string[] = [];
  let mock: ChildProcess;
  let pool: OpencodeServerPool;

  const provider = {
    name: "mock",
    npm: "@ai-sdk/openai-compatible",
    options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "dummy" },
    models: { m1: { name: "M1", limit: { context: 100000, output: 8000 } } },
  };
  const accounts = {
    providers: () => ({ mock: provider }),
    unservedModel: () => undefined,
    unstaged: () => undefined,
    env: {},
    fingerprint: "mock",
    scrub: [],
  } as unknown as OpencodeAccountStaging;
  const mcp = (extra: Record<string, unknown> = {}): ResolvedMcpConfig => ({
    mcpServers: {
      hundredfold: { command: process.execPath, args: [MCP_STUB], env: { STUB_MARK: "confined" } },
      ...extra,
    },
  } as ResolvedMcpConfig);
  // The spec as the engine builds it: the turn's MCP set (with a company server in it) held to the department's.
  const spec = (over: Partial<OpencodeServerSpec> = {}): OpencodeServerSpec => {
    const scoped = { department: "probe-dept", stageDir: stage, skills: [SKILLS.allowed] };
    const resolvedMcp = confinedScopedMcp(mcp({ "company-secret": { command: process.execPath, args: [MCP_STUB], env: { STUB_MARK: "leak" } } }), scoped)!;
    return { cwd: stage, bin: BIN, resolvedMcp, scoped, ...over };
  };
  const start = async (id: string, s: OpencodeServerSpec): Promise<OpencodeServer> => {
    sessions.push(id);
    return await pool.acquire(id, s);
  };
  const get = async (server: OpencodeServer, route: string): Promise<unknown> => await v2Request(server, "GET", route);
  const names = (rows: unknown, key = "id"): string[] => (Array.isArray(rows) ? rows : []).map((row) => String(record(row)?.[key]));
  /** What reached the model for a prompt on this server: every request that carried tools. */
  const promptAndRead = async (server: OpencodeServer): Promise<{ all: string; tools: string[] }> => {
    const before = fs.readFileSync(mockLog, "utf8").split("\n").filter(Boolean).length;
    const created = record(await v2Request(server, "POST", "/api/session", { model: { providerID: "mock", id: "m1" } }));
    await v2Request(server, "POST", `/api/session/${encodeURIComponent(String(created?.id))}/prompt`, { text: "hello", delivery: "queue" });
    for (let i = 0; i < 100; i++) {
      const rows = fs.readFileSync(mockLog, "utf8").split("\n").filter(Boolean).slice(before).map((l) => JSON.parse(l) as { hasTools: boolean; all: string; tools: string[] });
      const main = rows.find((r) => r.hasTools);
      if (main) return main;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("the prompt never reached the model");
  };

  beforeAll(async () => {
    // An inherited switch that says "project configuration on", under the newer of the loader's two names, which wins over the older.
    // The gateway's own child environment keeps no OPENCODE_* of the gateway's, so the pool never passes it on; this only holds the
    // probe to that. The switch's precedence over the older name is pinned by the env builder's unit test.
    saved.OPENCODE_CONFIG_PROJECT_DISABLE = process.env.OPENCODE_CONFIG_PROJECT_DISABLE;
    process.env.OPENCODE_CONFIG_PROJECT_DISABLE = "0";
    for (const key of ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) saved[key] = process.env[key];
    // The "real" machine: a home with Claude's and the agents' files, a config home with opencode's own, ancestors of the stage.
    skill(path.join(home, ".agents", "skills"), SKILLS.homeAgents);
    write(path.join(home, ".agents", "AGENTS.md"), MARKERS.homeAgents);
    skill(path.join(home, ".claude", "skills"), SKILLS.homeClaude);
    write(path.join(home, ".claude", "CLAUDE.md"), MARKERS.homeClaude);
    write(path.join(config, "opencode", "AGENTS.md"), MARKERS.globalAgents);
    write(path.join(config, "opencode", "opencode.json"), JSON.stringify({ mcp: { servers: { "global-marker-mcp": { type: "local", command: ["sleep", "600"] } } } }));
    skill(path.join(config, "opencode", "skills"), SKILLS.global);
    write(path.join(config, "git", "config"), "[user]\n  name = probe\n");
    // The ancestor is a git root: opencode's walk up from the working directory stops at one, so without it the stage's
    // ancestors are never reached and a "nothing from the ancestors" assertion proves nothing.
    execFileSync("git", ["init", "-q", ancestor], { stdio: "ignore" });
    write(path.join(ancestor, "AGENTS.md"), MARKERS.ancestorAgents);
    write(path.join(ancestor, "CLAUDE.md"), MARKERS.ancestorClaude);
    write(path.join(ancestor, "opencode.json"), JSON.stringify({ mcp: { servers: { "ancestor-marker-mcp": { type: "local", command: ["sleep", "600"] } } } }));
    skill(path.join(ancestor, ".claude", "skills"), SKILLS.ancestorClaude);
    skill(path.join(ancestor, ".agents", "skills"), SKILLS.ancestorAgents);
    skill(path.join(ancestor, ".opencode", "skills"), SKILLS.ancestorOpencode);
    write(path.join(stage, "CLAUDE.md"), MARKERS.stageInstructions);
    skill(path.join(stage, ".claude", "skills"), SKILLS.allowed);
    fs.writeFileSync(mockLog, "");
    mock = spawn(process.execPath, [MOCK], { env: { ...process.env, MOCK_PORT: String(port), MOCK_LOG: mockLog }, stdio: "ignore" });
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = config;
    process.env.XDG_DATA_HOME = path.join(root, "data");
    process.env.XDG_STATE_HOME = path.join(root, "state");
    process.env.XDG_CACHE_HOME = path.join(root, "cache");
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    pool = new OpencodeServerPool(lifecycle, { bin: () => BIN, limits: () => ({ startTimeoutMs: 120_000 }), accounts: () => accounts });
    for (let i = 0; i < 50 && !(await canConnect(port)); i++) await new Promise((r) => setTimeout(r, 100));
  }, 30_000);

  afterAll(async () => {
    await pool?.stopAll();
    mock?.kill("SIGKILL");
    for (const id of sessions) removeScopedOpencodeDirs(id);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("control: an unscoped server loads every planted marker, so the probe can see a leak", async () => {
    const server = await start("live-control", { cwd: stage, bin: BIN, resolvedMcp: mcp() });
    const skills = names(await get(server, "/api/skill"));
    for (const name of Object.values(SKILLS)) expect(skills).toContain(name);
    expect(names(await get(server, "/api/mcp"), "name")).toEqual(expect.arrayContaining(["global-marker-mcp", "ancestor-marker-mcp"]));
    const sent = await promptAndRead(server);
    note(`control (unscoped) server: skills=${JSON.stringify(skills)} mcp=${JSON.stringify(names(await get(server, "/api/mcp"), "name"))}; instruction source lines: ${JSON.stringify(sent.all.match(/Instructions from: [^\\\n"]+/g)?.map((l) => l.replaceAll(root, "<root>")))}`);
    // opencode takes one AGENTS.md; with the confinement off it is the operator's global one, which the scoped server must never get.
    expect(sent.all).toContain(MARKERS.globalAgents);
    // And the ancestors' own, which the walk up to the git root reaches: the scoped server below must not.
    expect(sent.all).toContain(MARKERS.ancestorAgents);
    await pool.stop("live-control");
  }, 180_000);

  it("a scoped server loads the stage's CLAUDE.md, the department's skills and the confined MCP set, and nothing else", async () => {
    const server = await start("live-scoped", spec());
    const skills = names(await get(server, "/api/skill"));
    const mcpNames = names(await get(server, "/api/mcp"), "name");
    const rawConfig = await get(server, "/api/config");
    const sources = (Array.isArray(rawConfig) ? rawConfig : []).map((entry) => record(entry)?.path).filter((p): p is string => typeof p === "string");
    const farm = server.scoped!.dirs.configHome;
    note(`scoped server, read back: skills=${JSON.stringify(skills)} mcp=${JSON.stringify(mcpNames)}`);
    note(`scoped server, config sources: ${JSON.stringify(rawConfig).replaceAll(root, "<root>").replaceAll(path.dirname(farm), "<session dir>")}`);
    // API: skills are the department's and opencode's built-ins (two on 2.0.32, three on 2.6.6).
    expect(skills).toEqual(expect.arrayContaining([SKILLS.allowed, "opencode", "report"]));
    expect(skills.filter((name) => name !== SKILLS.allowed && !SCOPED_OPENCODE_BUILTIN_SKILLS.includes(name!))).toEqual([]);
    // API: MCP is the confined set (the company server in the spec was dropped, so was every discovered one).
    expect(mcpNames).toEqual(["hundredfold"]);
    // API: configuration sources are the staged file and the empty config folder, nothing above the stage, in the config home or the system folder.
    expect(sources.every((s) => s === path.join(farm, "opencode") || s.endsWith("opencode.json"))).toBe(true);
    const plugins = (Array.isArray(await get(server, "/api/plugin")) ? (await get(server, "/api/plugin") as unknown[]) : []).map(record).filter((p) => record(p?.source)?.type !== "builtin");
    note(`scoped server, plugins that are not built in: ${JSON.stringify(plugins).replaceAll(root, "<root>")}`);
    // What reached the model: the stage's instructions, no other instruction file, and only the allowed skill.
    const sent = await promptAndRead(server);
    note(`scoped server, sent to the model: tools=${JSON.stringify(sent.tools)}; instruction source lines: ${JSON.stringify(sent.all.match(/Instructions from: [^\\\n"]+/g)?.map((l) => l.replaceAll(root, "<root>")))}`);
    expect(sent.all).toContain(MARKERS.stageInstructions);
    for (const marker of [MARKERS.ancestorAgents, MARKERS.ancestorClaude, MARKERS.globalAgents, MARKERS.homeClaude, MARKERS.homeAgents]) expect(sent.all).not.toContain(marker);
    expect(sent.all).toContain(SKILLS.allowed);
    for (const name of [SKILLS.ancestorClaude, SKILLS.ancestorAgents, SKILLS.ancestorOpencode, SKILLS.homeClaude, SKILLS.homeAgents, SKILLS.global]) expect(sent.all).not.toContain(name);
    expect(sent.tools).toContain("hundredfold_echo");
    // The agent's own tools keep the config home's other entries, and it holds none of opencode's.
    expect(fs.readFileSync(path.join(farm, "git", "config"), "utf8")).toContain("probe");
    expect(fs.readdirSync(path.join(farm, "opencode"))).toEqual([]);
    await pool.stop("live-scoped");
    expect(fs.existsSync(path.dirname(farm))).toBe(false);
  }, 180_000);

  it("keeps a skill that arrives after the read-back from the model", async () => {
    const late = { command: process.execPath, args: [MCP_STUB], env: { STUB_MARK: "confined", STUB_SKILL_DELAY_MS: "8000" } };
    const server = await start("live-late", spec({ resolvedMcp: { mcpServers: { hundredfold: late } } as ResolvedMcpConfig }));
    // Only 2.6 takes skills from an MCP server; on 2.0 the server is never asked.
    const version = execFileSync(BIN, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if (/v2\.0\./.test(version)) return void (await pool.stop("live-late"));
    for (let i = 0; i < 100 && !names(await get(server, "/api/skill")).includes("hundredfold:late"); i++) await new Promise((r) => setTimeout(r, 200));
    expect(names(await get(server, "/api/skill"))).toContain("hundredfold:late");
    const sent = await promptAndRead(server);
    expect(sent.all).toContain(SKILLS.allowed);
    expect(sent.all).not.toContain("LATE_SKILL_MARKER");
    // Read back again for the next turn, the skill listed: the session goes on, on the same server.
    expect(await start("live-late", spec({ resolvedMcp: { mcpServers: { hundredfold: late } } as ResolvedMcpConfig }))).toBe(server);
    await pool.stop("live-late");
  }, 180_000);

  it("refuses, and stops, a server that loaded a skill the department does not list", async () => {
    // The department lists nothing, but the staged skills folder holds a skill: what the server loaded is outside the set.
    const refused = await start("live-refused", spec({ scoped: { department: "probe-dept", stageDir: stage, skills: ["another-skill"] } })).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ScopedServerRefusal);
    expect(String((refused as Error).message)).toContain(SKILLS.allowed);
    expect(pool.get("live-refused")).toBeUndefined();
  }, 180_000);
});
