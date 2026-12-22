import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Employee, ResolvedMcpConfig } from "../../shared/types.js";
import type { RemoteExecutionConfig } from "../../shared/config-types.js";
import type { OpencodeAccountStaging } from "../opencode-accounts.js";
import { record } from "../opencode-v2-events.js";
import { v2Request } from "../opencode-v2-api.js";

/**
 * Live probe: a department-scoped opencode server on a REMOTE host, started through the gateway's own code path (the real
 * remote staging, the real serve command, the real pool and read-back) against a real OpenCode 2 binary. The host is this
 * machine, reached through the same ssh stand-in the unit tests use (a local shell with a login environment of the test's
 * choosing, and real `-L` forwards). The host is planted with markers where opencode would look: its home, its config
 * home, a config directory named by the login environment, and every ancestor of the department's stage directory
 * (a git root above it). A control server for an unscoped remote session, on the same host, shows the markers do load
 * without the confinement, so the probe is not vacuous.
 *
 * Skipped unless OPENCODE_SCOPED_LIVE=1:
 *
 *   OPENCODE_SCOPED_LIVE=1 OPENCODE2_BIN=/path/to/opencode-2.0.32 \
 *   pnpm exec vitest run src/engines/__tests__/opencode-scoped-remote-live.test.ts
 */

const RUN = process.env.OPENCODE_SCOPED_LIVE === "1";
const BIN = process.env.OPENCODE2_BIN ?? "opencode";
const here = path.dirname(new URL(import.meta.url).pathname);
const MOCK = path.join(here, "opencode-v2-mock-upstream.mjs");
const MCP_STUB = path.join(here, "opencode-v2-mcp-stub.mjs");

const hoisted = vi.hoisted(() => ({
  commands: [] as string[],
  argv: [] as string[][],
  login: {} as Record<string, string>,
  cwd: "",
  children: [] as Array<{ pid?: number }>,
  proxies: [] as Array<{ close: () => void }>,
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { standInSpawn } = await import("./helpers/remote-host-standin.js");
  return { ...actual, spawn: standInSpawn(actual.spawn, hoisted) };
});
vi.mock("../../gateway/gateway-info.js", () => ({
  readGatewayInfo: () => ({ port: 40123, secret: "hook-secret", token: "bearer-token" }),
}));
const registry = vi.hoisted(() => ({ facts: undefined as undefined | import("../remote-stage.js").RemoteFacts }));
vi.mock("../../gateway/department-registry.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  departmentRecord: (slug: string) => ({ slug, scope: "scoped", definition: { skills: ["allowed-skill"], mcp: [], instructions: "department" }, definitionError: null, definitionFile: null, warnings: [] }),
}));
vi.mock("../remote-stage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote-stage.js")>();
  return { ...actual, ensureRemoteReady: vi.fn(async () => ({ ready: true, facts: registry.facts })), forgetRemoteFacts: vi.fn() };
});

const { OpencodeServerPool, ScopedServerRefusal } = await import("../opencode-server.js");
type Spec = import("../opencode-server.js").OpencodeServerSpec;
type Server = import("../opencode-server.js").OpencodeServer;
const { PtyLifecycleManager } = await import("../pty-lifecycle.js");
const { clearRemoteStagingCache } = await import("../remote-stage.js");
const { employeeRemoteTarget } = await import("../../shared/remote-target.js");
const { resolveHundredfoldHome } = await import("../../shared/paths.js");
const { parseOpencodeVersion } = await import("../../shared/opencode-bin-version.js");

const MARKERS = {
  stageInstructions: "STAGE_INSTRUCTIONS_MARKER",
  rootAgents: "ROOT_AGENTS_MARKER",
  rootClaude: "ROOT_CLAUDE_MARKER",
  globalAgents: "GLOBAL_AGENTS_MARKER",
  homeClaude: "HOME_CLAUDE_MARKER",
  homeAgents: "HOME_AGENTS_MARKER",
  loginConfigDir: "LOGIN_CONFIG_DIR_MARKER",
};
const SKILLS = { allowed: "allowed-skill", rootClaude: "root-claude-skill", rootAgents: "root-agents-skill", rootOpencode: "root-opencode-skill", homeClaude: "home-claude-skill", homeAgents: "home-agents-skill", global: "global-skill", loginConfigDir: "login-config-dir-skill" };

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

describe.skipIf(!RUN || process.platform === "win32")("a department-scoped opencode server on a remote host, live", () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scoped-remote-live-")));
  const hostHome = path.join(base, "host");
  const config = path.join(hostHome, ".config");
  const loginConfigDir = path.join(base, "login-config-dir");
  const root = path.join(base, "root");
  const mockLog = path.join(base, "mock.jsonl");
  const port = 9300 + Math.floor(Math.random() * 150);
  const remote = { root, mount: path.join(base, "mount") } as RemoteExecutionConfig;
  const sessions: string[] = [];
  let mock: ChildProcess;
  let pool: InstanceType<typeof OpencodeServerPool>;
  const savedHome = resolveHundredfoldHome();

  const provider = {
    name: "mock",
    npm: "@ai-sdk/openai-compatible",
    options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "dummy" },
    models: { m1: { name: "M1", limit: { context: 100000, output: 8000 } } },
  };
  const accounts = { providers: () => ({ mock: provider }), unservedModel: () => undefined, unstaged: () => undefined, env: {}, fingerprint: "mock", scrub: [] } as unknown as OpencodeAccountStaging;
  const mcp = { mcpServers: { hundredfold: { command: process.execPath, args: [MCP_STUB], env: { STUB_MARK: "confined" } } } } as ResolvedMcpConfig;

  const employee = (department: string): Employee => ({
    name: "lab-dev", displayName: "Lab Dev", department, rank: "employee", engine: "opencode", model: "mock/m1", persona: "p", remoteHost: "box", remoteCwd: path.join(root, "work"),
  }) as Employee;
  const target = (department: string | null) => employeeRemoteTarget(employee(department ?? "eng"), { remoteRoot: root, departmentOf: () => department })!;

  const scopedSpec = (): Spec => {
    const remoteTarget = target("lab");
    return { cwd: base, bin: BIN, resolvedMcp: mcp, model: "mock/m1", scoped: { department: "lab", stageDir: path.join(base, "unused-local-stage"), skills: [SKILLS.allowed] }, ...remoteTarget } as Spec;
  };
  const controlSpec = (): Spec => ({ cwd: base, resolvedMcp: mcp, model: "mock/m1", ...target(null) }) as Spec;
  const start = async (id: string, spec: Spec): Promise<Server> => {
    sessions.push(id);
    return await pool.acquire(id, spec);
  };
  const get = async (server: Server, route: string): Promise<unknown> => await v2Request(server, "GET", route);
  const names = (rows: unknown, key = "id"): string[] => (Array.isArray(rows) ? rows : []).map((row) => String(record(row)?.[key]));
  const promptAndRead = async (server: Server): Promise<{ all: string; tools: string[] }> => {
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
    // The host: a home with Claude's and the agents' files, a config home with opencode's own, a config directory named by the
    // login environment, and a git root above the department's stage directory (opencode's walk up from the working directory
    // stops at one, so without it the ancestors are never reached and "nothing from the ancestors" proves nothing).
    skill(path.join(hostHome, ".agents", "skills"), SKILLS.homeAgents);
    write(path.join(hostHome, ".agents", "AGENTS.md"), MARKERS.homeAgents);
    skill(path.join(hostHome, ".claude", "skills"), SKILLS.homeClaude);
    write(path.join(hostHome, ".claude", "CLAUDE.md"), MARKERS.homeClaude);
    write(path.join(config, "opencode", "AGENTS.md"), MARKERS.globalAgents);
    write(path.join(config, "opencode", "opencode.json"), JSON.stringify({ mcp: { servers: { "global-marker-mcp": { type: "local", command: ["sleep", "600"] } } } }));
    skill(path.join(config, "opencode", "skills"), SKILLS.global);
    write(path.join(config, "git", "config"), "[user]\n  name = probe\n");
    write(path.join(loginConfigDir, "AGENTS.md"), MARKERS.loginConfigDir);
    skill(path.join(loginConfigDir, "skills"), SKILLS.loginConfigDir);
    fs.mkdirSync(path.join(root, "work"), { recursive: true });
    fs.mkdirSync(remote.mount, { recursive: true });
    execFileSync("git", ["init", "-q", root], { stdio: "ignore" });
    write(path.join(root, "AGENTS.md"), MARKERS.rootAgents);
    write(path.join(root, "CLAUDE.md"), MARKERS.rootClaude);
    write(path.join(root, "opencode.json"), JSON.stringify({ mcp: { servers: { "root-marker-mcp": { type: "local", command: ["sleep", "600"] } } } }));
    skill(path.join(root, ".claude", "skills"), SKILLS.rootClaude);
    skill(path.join(root, ".agents", "skills"), SKILLS.rootAgents);
    skill(path.join(root, ".opencode", "skills"), SKILLS.rootOpencode);
    // The department: the stage the gateway generates carries its instructions and its listed skill.
    const home = resolveHundredfoldHome();
    write(path.join(home, "knowledge", "departments", "lab", "INSTRUCTIONS.md"), `${MARKERS.stageInstructions}\n`);
    skill(path.join(home, "skills"), SKILLS.allowed);
    fs.writeFileSync(mockLog, "");
    mock = spawn(process.execPath, [MOCK], { env: { ...process.env, MOCK_PORT: String(port), MOCK_LOG: mockLog }, stdio: "ignore" });
    const version = parseOpencodeVersion(execFileSync(BIN, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    registry.facts = {
      home: hostHome, stageDir: path.join(hostHome, ".hundredfold-remote-stage"), nodeBin: process.execPath, opencodeBin: BIN,
      ...(version ? { opencodeVersion: version } : {}), hundredfoldVersion: "0.0.0", entryDir: path.join(hostHome, "entry"),
    };
    // What the host's login environment holds: the newer project-config switch set the wrong way (it wins over the older name),
    // a config directory, a provider key and a token. The scoped serve must start from none of them.
    hoisted.cwd = base;
    hoisted.login = {
      PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: hostHome, USER: "probe", XDG_CONFIG_HOME: config, XDG_DATA_HOME: path.join(base, "data"),
      XDG_STATE_HOME: path.join(base, "state"), XDG_CACHE_HOME: path.join(base, "cache"),
      OPENCODE_CONFIG_PROJECT_DISABLE: "0", OPENCODE_CONFIG_DIR: loginConfigDir, OPENAI_API_KEY: "login-key", GH_TOKEN: "login-token",
    };
    clearRemoteStagingCache();
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    pool = new OpencodeServerPool(lifecycle, { limits: () => ({ startTimeoutMs: 120_000 }), remote: () => remote, gatewayPort: () => 40123, accounts: () => accounts });
    for (let i = 0; i < 50 && !(await canConnect(port)); i++) await new Promise((r) => setTimeout(r, 100));
  }, 30_000);

  afterAll(async () => {
    await pool?.stopAll();
    await pool?.pendingRemoteKills();
    for (const child of hoisted.children.splice(0)) {
      if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }
    }
    for (const proxy of hoisted.proxies.splice(0)) proxy.close();
    mock?.kill("SIGKILL");
    void savedHome;
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("control: an unscoped remote session on the same host loads the planted markers, so the probe can see a leak", async () => {
    // Without the login's config directory: the home's, the config home's and the git root's files all load.
    const { OPENCODE_CONFIG_DIR: _dir, ...withoutDir } = hoisted.login;
    const saved = hoisted.login;
    hoisted.login = withoutDir;
    try {
      const server = await start("live-remote-control", controlSpec());
      const skills = names(await get(server, "/api/skill"));
      for (const name of [SKILLS.rootClaude, SKILLS.rootAgents, SKILLS.rootOpencode, SKILLS.homeClaude, SKILLS.homeAgents, SKILLS.global]) expect(skills, name).toContain(name);
      const sent = await promptAndRead(server);
      note(`control (unscoped, remote) server: skills=${JSON.stringify(skills)} mcp=${JSON.stringify(names(await get(server, "/api/mcp"), "name"))}`);
      expect(sent.all).toContain(MARKERS.rootAgents);
      await pool.stop("live-remote-control");
    } finally {
      hoisted.login = saved;
    }
    // With it: the directory the login names loads too.
    const named = await start("live-remote-control-dir", controlSpec());
    expect(names(await get(named, "/api/skill"))).toContain(SKILLS.loginConfigDir);
    expect((await promptAndRead(named)).all).toContain(MARKERS.loginConfigDir);
    note("control (unscoped, remote) server with the login's OPENCODE_CONFIG_DIR: its skill and instructions loaded");
    await pool.stop("live-remote-control-dir");
  }, 240_000);

  it("a scoped remote server loads the host's stage CLAUDE.md, the department's skills and the confined MCP set, and nothing else", async () => {
    const server = await start("live-remote-scoped", scopedSpec());
    const skills = names(await get(server, "/api/skill"));
    const mcpNames = names(await get(server, "/api/mcp"), "name");
    const rawConfig = await get(server, "/api/config");
    const sources = (Array.isArray(rawConfig) ? rawConfig : []).map((entry) => record(entry)?.path).filter((p): p is string => typeof p === "string");
    const farm = server.scoped!.dirs.configHome;
    const scrub = (text: string): string => text.replaceAll(base, "<host>");
    note(`scoped remote server, read back: skills=${JSON.stringify(skills)} mcp=${JSON.stringify(mcpNames)}`);
    note(`scoped remote server, config sources: ${scrub(JSON.stringify(rawConfig))}`);
    expect([...skills].sort()).toEqual([SKILLS.allowed, "opencode", "report"].sort());
    expect(mcpNames).toEqual(["hundredfold"]);
    expect(sources.every((s) => s === path.join(farm, "opencode") || s.endsWith("opencode.json"))).toBe(true);
    const sent = await promptAndRead(server);
    note(`scoped remote server, sent to the model: tools=${JSON.stringify(sent.tools)}; instruction source lines: ${JSON.stringify(scrub(sent.all).match(/Instructions from: [^\\\n"]+/g))}`);
    expect(sent.all).toContain(MARKERS.stageInstructions);
    for (const marker of Object.values(MARKERS).filter((marker) => marker !== MARKERS.stageInstructions)) expect(sent.all, marker).not.toContain(marker);
    expect(sent.all).toContain(SKILLS.allowed);
    for (const name of Object.values(SKILLS).filter((name) => name !== SKILLS.allowed)) expect(sent.all, name).not.toContain(name);
    expect(sent.tools).toContain("hundredfold_echo");
    // The agent's own tools keep the host's other config, and the server holds none of opencode's.
    expect(fs.readFileSync(path.join(farm, "git", "config"), "utf8")).toContain("probe");
    expect(fs.readdirSync(path.join(farm, "opencode"))).toEqual([]);
    // It runs in the department's stage directory on the host, under the session's own home.
    expect(server.remote?.remoteCwd).toBe(path.join(root, ".hundredfold-departments", "lab"));
    await pool.stop("live-remote-scoped");
  }, 240_000);

  it("refuses, and stops, a remote server that loaded a skill the department does not list", async () => {
    const refused = await start("live-remote-refused", { ...scopedSpec(), scoped: { department: "lab", stageDir: path.join(base, "unused-local-stage"), skills: ["another-skill"] } }).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ScopedServerRefusal);
    expect(String((refused as Error).message)).toContain(SKILLS.allowed);
    expect(pool.get("live-remote-refused")).toBeUndefined();
  }, 240_000);
});
