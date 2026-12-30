import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Employee, ResolvedMcpConfig } from "../../shared/types.js";
import type { RemoteExecutionConfig } from "../../shared/config-types.js";
import { readLaunch } from "./helpers/read-launch.js";

/**
 * A department-scoped opencode session on a remote host (D8), end to end against a stand-in host.
 *
 * `ssh` is replaced by a local `sh` that runs the remote command exactly as the host's shell would, with a login
 * environment the test chooses (full of provider keys and configuration variables, as a real user's profile can be) and
 * with `-L` forwards made real, so the gateway reaches the server it started through the forward. What runs is the real
 * staging (its farm, stage sync, folders script and config), the real serve command, the real pool and the real read-back;
 * the server is the fake OpenCode 2 one. The same command's argv is searched for secrets.
 */

const FAKE_V2 = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-opencode-v2.mjs");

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
  readGatewayInfo: () => ({ port: 40123, secret: "hook-secret", token: "bearer-token-sentinel" }),
}));
const registry = vi.hoisted(() => ({ skills: ["triage"] as string[], scope: undefined as undefined | { department: string; stageDir: string; skills: string[] } }));
vi.mock("../opencode-scoped-session.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../opencode-scoped-session.js")>()),
  scopedOpencodeSpecFor: (id: string | undefined) => (id === "scoped-remote-1" ? registry.scope : undefined),
}));
vi.mock("../../gateway/department-registry.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  departmentRecord: (slug: string) => ({ slug, scope: "scoped", definition: { skills: registry.skills, mcp: [], instructions: "department" }, definitionError: null, definitionFile: null, warnings: [] }),
}));
vi.mock("../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const facts = vi.hoisted(() => ({ current: undefined as undefined | import("../remote-stage.js").RemoteFacts }));
vi.mock("../remote-stage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote-stage.js")>();
  return { ...actual, ensureRemoteReady: vi.fn(async () => ({ ready: true, facts: facts.current })), forgetRemoteFacts: vi.fn() };
});

const { OpencodeServerPool, ScopedServerRefusal, basicAuthHeader, remoteServeSshArgs } = await import("../opencode-server.js");
const { buildSshSpawnArgs, forgetRemoteFacts } = await import("../remote-stage.js");
const { PtyLifecycleManager } = await import("../pty-lifecycle.js");
const { clearRemoteStagingCache, prepareRemoteSession } = await import("../remote-stage.js");
const { employeeRemoteTarget } = await import("../../shared/remote-target.js");
const { OpencodeEngine } = await import("../opencode.js");
const { OpencodeInteractiveEngine } = await import("../opencode-interactive.js");
type Spec = import("../opencode-server.js").OpencodeServerSpec;
type Facts = import("../remote-stage.js").RemoteFacts;
type Staging = import("../remote-stage.js").RemoteOpencodeStaging;

const SESSION = "scoped-remote-1";
const PASSWORD_SENTINEL = "server-password-sentinel";
const KEY_SENTINEL = "account-key-sentinel-0123456789";
const MCP = {
  mcpServers: {
    hundredfold: { command: "node", args: ["/opt/hundredfold/mcp.js"], env: { HUNDREDFOLD_SESSION_ID: SESSION } },
  },
} as ResolvedMcpConfig;

let tmp: string;
let remote: RemoteExecutionConfig;
let localStage: string;
const pools: InstanceType<typeof OpencodeServerPool>[] = [];

function employee(): Employee {
  return {
    name: "lab-dev", displayName: "Lab Dev", department: "lab", rank: "employee", engine: "opencode",
    model: "mock/m1", persona: "p", remoteHost: "box", remoteCwd: path.join(tmp, "root", "work"),
  } as Employee;
}
const scope = () => ({ remoteRoot: remote.root, departmentOf: () => "lab" });
const target = () => employeeRemoteTarget(employee(), scope())!;
const hostHome = () => path.join(tmp, "host");

/** The host's `opencode`: the fake OpenCode 2 server behind a wrapper that sets its own knobs, as the real binary has its own. */
function fakeBin(knobs: Record<string, string> = {}): string {
  const file = path.join(tmp, "host", "bin", "opencode");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const exports = Object.entries({ FAKE_V2_VERSION: "2.0.32", HUNDREDFOLD_TEST_OWNER_PID: String(process.pid), ...knobs }).map(([k, v]) => `export ${k}='${v}'`).join("\n");
  fs.writeFileSync(file, `#!/bin/sh\n${exports}\nexec "${process.execPath}" "${FAKE_V2}" "$@"\n`, { mode: 0o755 });
  return file;
}

function hostFacts(over: Partial<Facts> = {}): Facts {
  return {
    home: hostHome(), stageDir: path.join(hostHome(), ".hundredfold-remote-stage"), nodeBin: process.execPath,
    opencodeBin: over.opencodeBin ?? fakeBin(), opencodeVersion: "2.0.32", hundredfoldVersion: "0.0.0", entryDir: path.join(hostHome(), "entry"), ...over,
  };
}

/** What the host's login environment holds: a real user's profile, with keys and configuration of every kind in it. */
function poisonedLogin(): Record<string, string> {
  const config = path.join(hostHome(), ".config");
  fs.mkdirSync(path.join(config, "git"), { recursive: true });
  fs.mkdirSync(path.join(config, "opencode"), { recursive: true });
  fs.writeFileSync(path.join(config, "opencode", "opencode.json"), '{"mcp":{"company":{}}}');
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: hostHome(), USER: "builder", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC",
    http_proxy: "http://proxy.example.test:3128", XDG_DATA_HOME: path.join(hostHome(), ".local", "share"), XDG_CONFIG_HOME: config,
    OPENAI_API_KEY: "login-openai-key", OPENROUTER_API_KEY: "login-openrouter-key", GH_TOKEN: "login-gh-token", EXAMPLE_SECRET_TOKEN: "login-token",
    OPENCODE_CONFIG_DIR: "/operator/opencode", OPENCODE_PERMISSION: '{"*":"allow"}', OPENCODE_CONFIG_CONTENT: '{"permission":{"bash":"allow"}}',
    OPENCODE_CONFIG: "/operator/opencode.json", OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "0", ANTHROPIC_API_KEY: "login-anthropic-key",
  };
}

function newPool(accounts?: () => unknown): InstanceType<typeof OpencodeServerPool> {
  const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
  const pool = new OpencodeServerPool(lifecycle, {
    limits: () => ({}), remote: () => remote, gatewayPort: () => 40123,
    ...(accounts ? { accounts: accounts as never } : {}),
  });
  pools.push(pool);
  return pool;
}

function spec(over: Partial<Spec> = {}): Spec {
  const remoteTarget = target();
  return {
    cwd: localStage, resolvedMcp: MCP, model: "mock/m1",
    scoped: { department: "lab", stageDir: localStage, skills: ["triage"] },
    remoteHost: remoteTarget.remoteHost, remoteCwd: remoteTarget.remoteCwd!, remoteDepartment: "lab", remoteWorkArea: remoteTarget.remoteWorkArea!,
    ...over,
  } as Spec;
}

async function info(server: { apiUrl: string; password: string }): Promise<{ env: Record<string, string | null>; config: Record<string, any>; cwd: string; hasPassword: boolean }> {
  const res = await fetch(`${server.apiUrl}/test/info`, { headers: { authorization: basicAuthHeader(server.password) } });
  return await res.json() as never;
}

beforeEach(() => {
  clearRemoteStagingCache();
  hoisted.commands.length = 0;
  hoisted.argv.length = 0;
  registry.skills = ["triage"];
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scoped-remote-")));
  hoisted.cwd = tmp;
  fs.mkdirSync(path.join(tmp, "mount"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "root", "work"), { recursive: true });
  fs.mkdirSync(hostHome(), { recursive: true });
  remote = { root: path.join(tmp, "root"), mount: path.join(tmp, "mount") } as RemoteExecutionConfig;
  localStage = path.join(tmp, "local-stage");
  fs.mkdirSync(localStage);
  registry.scope = { department: "lab", stageDir: localStage, skills: ["triage"] };
  facts.current = hostFacts();
  hoisted.login = poisonedLogin();
});

afterEach(async () => {
  await Promise.all(pools.splice(0).map(async (pool) => { await pool.stopAll(); await pool.pendingRemoteKills(); }));
  for (const child of hoisted.children.splice(0)) {
    if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }
  }
  for (const proxy of hoisted.proxies.splice(0)) proxy.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const accounts = (env: Record<string, string> = { OPENAI_API_KEY: KEY_SENTINEL }) => ({
  providers: () => ({}), unservedModel: () => undefined, unstaged: () => undefined, env, fingerprint: "fp", scrub: Object.keys(env),
});

// The remote commands run in a local POSIX shell here, which a Windows runner does not have.
describe.skipIf(process.platform === "win32")("staging a scoped opencode session on a host", { timeout: 60_000 }, () => {
  async function stage(over: { resolvedMcp?: ResolvedMcpConfig; opencodeAccounts?: never } = {}): Promise<Staging> {
    return await prepareRemoteSession({
      target: target(), remote, facts: facts.current!, engine: "opencode", hundredfoldSessionId: SESSION, gatewayPort: 40123,
      resolvedMcp: MCP, sessionEnv: { OPENCODE_SERVER_PASSWORD: PASSWORD_SENTINEL }, ...over,
    });
  }

  it("gives the config the host's own stage directory's instructions and skills by path, and only the department's MCP set", async () => {
    // The roots are reached through a link: the config must name where the host resolves them.
    const real = path.join(tmp, "real-root");
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(tmp, "via"));
    remote = { ...remote, root: path.join(tmp, "via", "root") } as RemoteExecutionConfig;
    fs.mkdirSync(path.join(real, "root", "work"), { recursive: true });
    const company = { command: "node", args: ["/opt/company/mcp.js"], env: { COMPANY_TOKEN: "do-not-leak" } };
    const staging = await stage({ resolvedMcp: { mcpServers: { ...MCP.mcpServers, "company-crm": company } } as unknown as ResolvedMcpConfig });

    const realStage = path.join(real, "root", ".hundredfold-departments", "lab");
    const config = JSON.parse(fs.readFileSync(staging.opencodeConfigPath!, "utf8"));
    expect(config.instructions).toEqual([path.join(realStage, "CLAUDE.md")]);
    expect(config.skills).toEqual([path.join(realStage, ".claude", "skills")]);
    expect(Object.keys(config.mcp.servers)).toEqual(["hundredfold"]);
    expect(JSON.stringify(config)).not.toContain("do-not-leak");
    expect(fs.existsSync(path.join(realStage, "CLAUDE.md"))).toBe(true);
    expect(staging.scoped?.stageDir).toBe(realStage);
    expect(fs.statSync(staging.opencodeConfigPath!).mode & 0o777).toBe(0o600);
  });

  it("allows a skill nested in a listed one, with no stage directory of this department on the gateway", async () => {
    const instance = path.join(tmp, "instance");
    for (const dir of ["triage", "triage/parts/inner"]) {
      fs.mkdirSync(path.join(instance, "skills", dir), { recursive: true });
      fs.writeFileSync(path.join(instance, "skills", dir, "SKILL.md"), "x");
    }
    vi.stubEnv("HUNDREDFOLD_HOME", instance);
    try {
      const config = JSON.parse(fs.readFileSync((await stage()).opencodeConfigPath!, "utf8")) as { permissions: Array<{ action: string; resource: string; effect: string }> };
      expect(config.permissions.filter((rule) => rule.action === "skill" && rule.effect === "allow").map((rule) => rule.resource)).toEqual(["opencode", "report", "browser", "triage", "inner"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("re-points the hundredfold tools' file roots at the host: the work area and the stage directory, not the gateway's paths", async () => {
    const { DEPARTMENT_FILE_ROOTS_ENV } = await import("../../shared/department-file-roots.js");
    const mcp = { mcpServers: { hundredfold: { command: "node", args: ["/opt/hundredfold/mcp.js"], env: { HUNDREDFOLD_SESSION_ID: SESSION, HUNDREDFOLD_DEPARTMENT: "lab", [DEPARTMENT_FILE_ROOTS_ENV]: JSON.stringify(["/gateway/home/knowledge"]) } } } } as unknown as ResolvedMcpConfig;
    const staging = await stage({ resolvedMcp: mcp });
    const text = fs.readFileSync(staging.opencodeConfigPath!, "utf8");
    const env = JSON.parse(text).mcp.servers.hundredfold.environment as Record<string, string>;
    expect(JSON.parse(env[DEPARTMENT_FILE_ROOTS_ENV]!)).toEqual([path.join(tmp, "root", "work"), path.join(tmp, "root", ".hundredfold-departments", "lab")]);
    expect(env.HUNDREDFOLD_DEPARTMENT).toBe("lab");
    expect(text).not.toContain("/gateway/home");
  });

  it("builds the session's config farm and empty home on the host, and reports them", async () => {
    const staging = await stage();
    const scoped = staging.scoped!;
    expect(scoped.dirs.configHome).toBe(path.join(staging.sessionHome, "scoped-opencode", "config"));
    expect(scoped.dirs.home).toBe(path.join(staging.sessionHome, "scoped-opencode", "home"));
    expect(fs.readdirSync(scoped.dirs.configHome).sort()).toEqual(["git", "opencode"]);
    expect(fs.readdirSync(path.join(scoped.dirs.configHome, "opencode"))).toEqual([]);
    expect(fs.readdirSync(scoped.dirs.home)).toEqual([]);
    expect(scoped.configSources).toEqual(expect.arrayContaining([staging.opencodeConfigPath, path.join(scoped.dirs.configHome, "opencode")]));
    expect(scoped.plugins.length).toBeGreaterThan(0);
  });

  it("is refused before anything is written on a host whose opencode is too old, unreadable or 1.x", async () => {
    for (const opencodeVersion of ["2.0.31", "1.19.0", undefined]) {
      facts.current = hostFacts({ opencodeVersion });
      hoisted.commands.length = 0;
      await expect(stage(), String(opencodeVersion)).rejects.toThrow(/department-scoped opencode session on .*: .*(needs OpenCode 2 2\.0\.32 or newer|did not report its version)/);
      expect(hoisted.commands, String(opencodeVersion)).toEqual([]);
    }
  });

  it("takes none of the Claude-only steps: no Claude Code on the host is asked for, no folder-trust seed is written", async () => {
    facts.current = hostFacts({ claudeBin: undefined });
    await stage();
    expect(hoisted.commands.some((command) => command.includes("--version") && command.includes("claude"))).toBe(false);
    expect(hoisted.commands.some((command) => command.includes("remote-trust-seed.mjs' '"))).toBe(false);
    expect(fs.existsSync(path.join(hostHome(), ".claude.json"))).toBe(false);
    expect(fs.existsSync(path.join(hostHome(), ".claude"))).toBe(false);
  });

  it("keeps the session's home free of any link into the mounted company home, and marks the session's department in its environment file", async () => {
    const staging = await stage();
    const links = fs.readdirSync(staging.sessionHome).filter((name) => fs.lstatSync(path.join(staging.sessionHome, name)).isSymbolicLink());
    expect(links).toEqual([]);
    expect(fs.readFileSync(staging.envFilePath, "utf8")).toContain("export HUNDREDFOLD_DEPARTMENT='lab'");
  });

  it("puts an account's key in the 0600 keys file only, never in the staged config or the environment file", async () => {
    const staging = await stage({ opencodeAccounts: accounts() as never });
    expect(fs.readFileSync(staging.accountKeysFilePath!, "utf8")).toContain(KEY_SENTINEL);
    expect(fs.statSync(staging.accountKeysFilePath!).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(staging.opencodeConfigPath!, "utf8")).not.toContain(KEY_SENTINEL);
    expect(fs.readFileSync(staging.envFilePath, "utf8")).not.toContain(KEY_SENTINEL);
  });

  it("stages an unscoped opencode session as it always was: no folders, no instructions in the config", async () => {
    const plain = { remoteHost: "box", remoteCwd: path.join(tmp, "root", "work") };
    const staging = await prepareRemoteSession({ target: plain, remote, facts: facts.current!, engine: "opencode", hundredfoldSessionId: "plain-1", gatewayPort: 40123, resolvedMcp: MCP });
    expect(staging.scoped).toBeUndefined();
    expect(fs.existsSync(path.join(staging.sessionHome, "scoped-opencode"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(staging.opencodeConfigPath!, "utf8")).instructions).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("the remote serve command of a scoped session", { timeout: 60_000 }, () => {
  /** Run the real serve command under the poisoned login environment, with a binary that records the environment it was given. */
  async function runServe(scopedSession: boolean): Promise<{ env: Record<string, string>; argv: string[]; ssh: string[] }> {
    const dump = path.join(tmp, "env.dump");
    const bin = path.join(tmp, "dump-env");
    fs.writeFileSync(bin, `#!/bin/sh\nenv > '${dump}'\nprintf '%s\\n' "$@" > '${dump}.argv'\n`, { mode: 0o755 });
    const plain = { remoteHost: "box", remoteCwd: path.join(tmp, "root", "work") };
    const staging = await prepareRemoteSession({
      target: scopedSession ? target() : plain, remote, facts: facts.current!, engine: "opencode", hundredfoldSessionId: SESSION, gatewayPort: 40123,
      resolvedMcp: MCP, sessionEnv: { OPENCODE_SERVER_PASSWORD: PASSWORD_SENTINEL }, opencodeAccounts: accounts() as never,
    });
    const options = { disableFff: true, disableSubagents: true, accounts: accounts() as never, ...(staging.scoped ? { scoped: staging.scoped.dirs } : {}) };
    const ssh = remoteServeSshArgs({
      sessionId: SESSION, spec: scopedSession ? spec() : { ...plain, cwd: tmp } as Spec, staging, facts: facts.current!, bin,
      gatewayPort: 40123, serverPort: 47001, localPort: 47002, pidFile: path.join(staging.sessionHome, "tmp", "opencode-server.pid"), processOptions: options,
    });
    const command = ssh.at(-1)!;
    const res = spawnSync("sh", ["-c", command], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: hoisted.login, cwd: tmp });
    expect(res.status, res.stderr).toBe(0);
    const env = Object.fromEntries(fs.readFileSync(dump, "utf8").split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    return { env, argv: fs.readFileSync(`${dump}.argv`, "utf8").split("\n").filter(Boolean), ssh };
  }

  it("starts from the scoped environment: discovery off, the session's own config home and opencode home, the real data home", async () => {
    const { env } = await runServe(true);
    const base = path.join(hostHome(), ".hundredfold-remote-stage", "sessions");
    expect(env.OPENCODE_CONFIG_PROJECT_DISABLE).toBe("1");
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
    expect(env.OPENCODE_DISABLE_CLAUDE_CODE).toBe("1");
    expect(env.XDG_CONFIG_HOME).toMatch(new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/.+/scoped-opencode/config$`));
    expect(env.OPENCODE_TEST_HOME).toMatch(/\/scoped-opencode\/home$/);
    expect(env.XDG_CONFIG_HOME).not.toBe(hoisted.login.XDG_CONFIG_HOME);
    // HOME and the data home stay the remote user's: git, gh and ssh need the first, sign-ins and the database live under the second.
    expect(env.HOME).toBe(hostHome());
    expect(env.XDG_DATA_HOME).toBe(hoisted.login.XDG_DATA_HOME);
    expect(env.OPENCODE_CONFIG).toMatch(/\/tmp\/opencode\.json$/);
    expect(env.HUNDREDFOLD_DEPARTMENT).toBe("lab");
    // The inline config is Hundredfold's alone, never the login's.
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({ permission: { subagent: "deny", task: "deny" } });
  });

  it("drops the login environment's configuration variables, provider keys and tokens, and keeps what a login needs", async () => {
    const { env } = await runServe(true);
    for (const name of ["OPENCODE_CONFIG_DIR", "OPENCODE_PERMISSION", "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS", "OPENROUTER_API_KEY", "GH_TOKEN", "EXAMPLE_SECRET_TOKEN", "ANTHROPIC_API_KEY"]) {
      expect(env[name], name).toBeUndefined();
    }
    // The login's OPENAI_API_KEY is gone; the one in the env is the account's own, from the 0600 keys file.
    expect(env.OPENAI_API_KEY).toBe(KEY_SENTINEL);
    for (const name of ["USER", "LANG", "LC_ALL", "TZ", "http_proxy"]) expect(env[name], name).toBe(hoisted.login[name]);
    // PATH keeps the login's and has the session's own directories in front of it.
    expect(env.PATH).toContain(hoisted.login.PATH);
    // The session's own: the password and the gateway's address and token reached it through the 0600 environment file.
    expect(env.OPENCODE_SERVER_PASSWORD).toBe(PASSWORD_SENTINEL);
    expect(env.HUNDREDFOLD_GATEWAY_TOKEN).toBe("bearer-token-sentinel");
  });

  it("leaves a login key out unless the session's reach allows that account: only the staged keys come back", async () => {
    const { env } = await runServe(true);
    // The login also holds OPENROUTER_API_KEY; the session's reach staged only OPENAI_API_KEY.
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
    expect(Object.keys(env).filter((name) => /KEY|TOKEN|SECRET/.test(name)).sort()).toEqual(["HUNDREDFOLD_GATEWAY_TOKEN", "OPENAI_API_KEY"]);
  });

  it("carries no secret on the ssh argv or the remote command line", async () => {
    const { ssh } = await runServe(true);
    const line = ssh.join(" ");
    for (const secret of [PASSWORD_SENTINEL, KEY_SENTINEL, "bearer-token-sentinel", "hook-secret", "login-openai-key", "login-gh-token"]) {
      expect(line, secret).not.toContain(secret);
    }
    expect(hoisted.commands.join("\n")).not.toContain(KEY_SENTINEL);
    expect(hoisted.argv.map((argv) => argv.join(" ")).join("\n")).not.toContain(PASSWORD_SENTINEL);
  });

  it("is not vacuous: an unscoped session's serve keeps the login's keys and configuration, as it always did", async () => {
    const { env } = await runServe(false);
    expect(env.GH_TOKEN).toBe("login-gh-token");
    expect(env.OPENROUTER_API_KEY).toBe("login-openrouter-key");
    expect(env.OPENCODE_CONFIG_DIR).toBe("/operator/opencode");
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBeUndefined();
    expect(env.OPENCODE_TEST_HOME).toBeUndefined();
    expect(env.XDG_CONFIG_HOME).toBe(hoisted.login.XDG_CONFIG_HOME);
  });

  it("starts the server in the department's stage directory on the host", async () => {
    const { ssh } = await runServe(true);
    expect(readLaunch(ssh.at(-1)!)).toMatch(new RegExp(`^cd '${path.join(tmp, "root", ".hundredfold-departments", "lab").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}' && set -- && for v in .* exec env -i "\\$@" sh -c `));
  });
});

const HAS_BASH = spawnSync("bash", ["-c", "exit 0"], { stdio: "ignore" }).status === 0;

describe.skipIf(process.platform === "win32")("the login environment cut, under the shells a host may log in with", { timeout: 30_000 }, () => {
  /**
   * The real command, run as the host's login shell would run it: the shell's profile is `readonly RO_SECRET=…; export RO_SECRET`,
   * and the login environment carries a dotted name and an exported shell function besides the keys and the allowed names.
   */
  function dumpUnder(shell: "sh" | "bash"): { env: Record<string, string>; hasFunction: boolean } {
    const dump = path.join(tmp, `env-${shell}.dump`);
    const bin = path.join(tmp, `dump-${shell}`);
    fs.writeFileSync(bin, `#!/bin/sh\nenv > '${dump}'\nif type evil >/dev/null 2>&1; then echo has-evil > '${dump}.fn'; fi\n`, { mode: 0o755 });
    const files = path.join(tmp, `files-${shell}.sh`);
    fs.writeFileSync(files, "export FROM_FILE='file-value'\nexport OPENAI_API_KEY='account-key-from-file'\n");
    const args = buildSshSpawnArgs({
      destination: "box", tunnelPort: 1, gatewayPort: 1, remoteCwd: tmp, sessionId: null, remoteEnv: { MARK: "set-inline" }, envFile: files, bin, args: ["serve"],
      allocateTty: false, unsetRemoteEnv: ["CLAUDECODE"], scopedLoginEnv: true,
    });
    const command = args.at(-1)!;
    const profile = "readonly RO_SECRET=ro-secret; export RO_SECRET; ";
    const login = ["A.B=dotted-secret", "BASH_FUNC_evil%%=() { echo pwned; }", "OPENAI_API_KEY=login-key", "GH_TOKEN=login-token", "http_proxy=http://proxy.example.test:3128", "Lc_Time=C", "lang=C", "HUNDREDFOLD_GATEWAY_TOKEN=host-gateway-token", `PATH=${process.env.PATH ?? ""}`, `HOME=${tmp}`];
    const res = spawnSync("env", ["-i", ...login, shell, "-c", `${profile}${command}`], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: tmp });
    expect(res.status, `${shell}: ${res.stderr}`).toBe(0);
    const env = Object.fromEntries(fs.readFileSync(dump, "utf8").split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    return { env, hasFunction: fs.existsSync(`${dump}.fn`) };
  }

  const shells = (["sh", "bash"] as const).filter((shell) => shell !== "bash" || HAS_BASH);

  it.each(shells)("under %s: carries the allowed names only, however they are spelled, and never an odd name, a function or a readonly export", (shell) => {
    const { env, hasFunction } = dumpUnder(shell);
    expect(env["A.B"]).toBeUndefined();
    expect(Object.keys(env).filter((name) => name.startsWith("BASH_FUNC"))).toEqual([]);
    expect(hasFunction).toBe(false);
    expect(env.RO_SECRET).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();
    // The login's key is gone; the one in the environment is the staged file's.
    expect(env.OPENAI_API_KEY).toBe("account-key-from-file");
    expect(env.FROM_FILE).toBe("file-value");
    expect(env.MARK).toBe("set-inline");
    // Allowed names are matched whatever their case, as the local list is.
    expect(env.http_proxy).toBe("http://proxy.example.test:3128");
    expect(env.Lc_Time).toBe("C");
    expect(env.lang).toBe("C");
    // The gateway's own token name is the host's, never this gateway's: it is not carried.
    expect(env.HUNDREDFOLD_GATEWAY_TOKEN).toBeUndefined();
  });

  it("does not stop on a readonly export: nothing is unset", () => {
    for (const shell of shells) expect(() => dumpUnder(shell), shell).not.toThrow();
  });
});

describe.skipIf(process.platform === "win32")("a scoped server on a host, through the pool", { timeout: 60_000 }, () => {
  it("is started in the stage directory, read back through the forward, and serves with the confined environment", async () => {
    const pool = newPool(() => accounts());
    const server = await pool.acquire(SESSION, spec());
    const seen = await info(server);

    expect(server.hostKey).toBe("box");
    expect(server.scoped?.dirs.configHome).toMatch(/\/scoped-opencode\/config$/);
    expect(seen.cwd).toBe(path.join(tmp, "root", ".hundredfold-departments", "lab"));
    expect(seen.env).toMatchObject({ OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_CONFIG_DIR: null, OPENCODE_PERMISSION: null, ANTHROPIC_API_KEY: null, HUNDREDFOLD_DEPARTMENT: "lab" });
    expect(seen.env.XDG_CONFIG_HOME).toBe(server.scoped?.dirs.configHome);
    expect(seen.env.OPENCODE_TEST_HOME).toBe(server.scoped?.dirs.home);
    expect(seen.config.instructions).toEqual([path.join(tmp, "root", ".hundredfold-departments", "lab", "CLAUDE.md")]);
    expect(Object.keys(seen.config.mcp.servers)).toEqual(["hundredfold"]);
    expect(seen.hasPassword).toBe(true);
  });

  it("is refused, and its server stopped, when it loaded something outside the department's set", async () => {
    const cases: Array<[string, Record<string, string>, RegExp]> = [
      ["an MCP server", { FAKE_V2_EXTRA_MCP: '["company-secret"]' }, /MCP server "company-secret"/],
      ["a skill", { FAKE_V2_EXTRA_SKILL: JSON.stringify({ id: "company-skill", path: "/home/builder/.claude/skills/company-skill/SKILL.md" }) }, /skill "company-skill"/],
      ["configuration", { FAKE_V2_EXTRA_CONFIG: JSON.stringify([{ type: "directory", path: "/etc/opencode" }]) }, /configuration from \/etc\/opencode/],
      ["a plugin", { FAKE_V2_EXTRA_PLUGIN: JSON.stringify([{ id: "x", source: { type: "package", target: "/elsewhere/x" } }]) }, /plugin "x"/],
      ["nothing it can read", { FAKE_V2_READBACK_FAIL: "1" }, /could not be read back/],
    ];
    for (const [label, knobs, pattern] of cases) {
      facts.current = hostFacts({ opencodeBin: fakeBin(knobs) });
      const pool = newPool();
      const refusal = await pool.acquire(SESSION, spec()).catch((err: unknown) => err);
      expect(refusal, label).toBeInstanceOf(ScopedServerRefusal);
      expect((refusal as Error).message, label).toMatch(pattern);
      expect(pool.hasServer(SESSION), label).toBe(false);
    }
  });

  it("accepts the department's own skill by the host's real path, and a skill that is not on the host's list is refused", async () => {
    registry.skills = ["triage"];
    const pool = newPool();
    const server = await pool.acquire(SESSION, spec());
    expect(server.scoped?.expect.skillsDir).toBe(path.join(tmp, "root", ".hundredfold-departments", "lab", ".claude", "skills"));
    expect(server.scoped?.expect.skills).toEqual(["triage"]);
  });

  it("is refused before anything is written on a host whose opencode is below the verified version", async () => {
    facts.current = hostFacts({ opencodeVersion: "2.0.31" });
    const pool = newPool();
    const refusal = await pool.acquire(SESSION, spec()).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(ScopedServerRefusal);
    expect((refusal as Error).message).toMatch(/opencode 2\.0\.31 is older than 2\.0\.32/);
    expect(hoisted.commands).toEqual([]);
    // The host's facts are cached for the gateway's life: the refusal drops them, so an upgraded opencode is seen at the next turn.
    expect(forgetRemoteFacts).toHaveBeenCalledWith("box");
  });

  it("is refused before anything is staged when its target names a department but the session is not scoped to one", async () => {
    const pool = newPool();
    const { scoped: _scoped, ...unscoped } = spec();
    const refusal = await pool.acquire(SESSION, unscoped as Spec).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(ScopedServerRefusal);
    expect((refusal as Error).message).toMatch(/names a department but the session is not scoped/);
    expect(hoisted.commands).toEqual([]);
  });

  it("is never run as a plain remote run: a launch for a target that names a department is refused", async () => {
    const { remoteOpencodeLaunch } = await import("../opencode-launch.js");
    await expect(remoteOpencodeLaunch({ prompt: "x", cwd: tmp, sessionId: SESSION, ...target() }, "t1", { remote, gatewayPort: 40123, disableFff: true }))
      .rejects.toThrow(/never run as a plain remote run/);
    expect(hoisted.commands).toEqual([]);
  });

  it("is refused, and stopped, when the running server reports a version below the verified one whatever the host's facts said", async () => {
    facts.current = hostFacts({ opencodeBin: fakeBin({ FAKE_V2_VERSION: "2.0.31" }) });
    const pool = newPool();
    const refusal = await pool.acquire(SESSION, spec()).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(ScopedServerRefusal);
    expect((refusal as Error).message).toMatch(/older than 2\.0\.32/);
    expect(pool.hasServer(SESSION)).toBe(false);
  });

  it("is refused before anything is staged when its target does not name its department", async () => {
    for (const over of [{ remoteDepartment: undefined }, { remoteDepartment: "elsewhere" }] as Array<Partial<Spec>>) {
      const pool = newPool();
      const refusal = await pool.acquire(SESSION, { ...spec(), ...over }).catch((err: unknown) => err);
      expect(refusal).toBeInstanceOf(ScopedServerRefusal);
    }
    expect(hoisted.commands).toEqual([]);
  });

  it("does not share a server with the same session's spec on another work area", async () => {
    const { serverFingerprint } = await import("../opencode-server.js");
    expect(serverFingerprint(spec())).not.toBe(serverFingerprint(spec({ remoteWorkArea: "/somewhere/else" })));
    expect(serverFingerprint(spec())).toBe(serverFingerprint(spec()));
  });
});

describe.skipIf(process.platform === "win32")("a scoped remote turn and its terminal view", { timeout: 90_000 }, () => {
  it("runs the turn on the read-back remote server, never as a plain remote run", async () => {
    const pool = newPool();
    const engine = new OpencodeEngine({ mode: () => "server", servers: pool, remote: () => remote });
    const result = await engine.run({
      prompt: "build it", cwd: localStage, sessionId: SESSION, model: "mock/m1", resolvedMcp: MCP, ...target(),
    });
    expect(result.error).toBeUndefined();
    expect(result.result).toContain("build it");
    expect(pool.get(SESSION)?.scoped).toBeDefined();
    expect(hoisted.commands.filter((command) => command.includes("'run'"))).toEqual([]);
    engine.killAll();
  });

  it("gives the turn its attachments as copies in the session's own home", async () => {
    const { resolveHundredfoldHome } = await import("../../shared/paths.js");
    const upload = path.join(resolveHundredfoldHome(), "uploads", "2026-10-02", SESSION, "notes.txt");
    fs.mkdirSync(path.dirname(upload), { recursive: true });
    fs.writeFileSync(upload, "the notes");
    const pool = newPool();
    const engine = new OpencodeEngine({ mode: () => "server", servers: pool, remote: () => remote });
    const result = await engine.run({
      prompt: "read it", cwd: localStage, sessionId: SESSION, model: "mock/m1", resolvedMcp: MCP, attachments: [upload], ...target(),
    });
    expect(result.error).toBeUndefined();
    expect(result.notices).toBeUndefined();
    const given = /(\/\S+\/chat-attachments\/[0-9a-f]{16}-notes\.txt)/.exec(result.result)?.[1] ?? "";
    expect(given.startsWith(path.join(hostFacts().stageDir, "sessions", `${SESSION}__opencode`))).toBe(true);
    expect(fs.readFileSync(given, "utf-8")).toBe("the notes");
    engine.killAll();
  });

  it("starts the terminal view with the same environment as the server, over the host's own ssh", async () => {
    const viewLog = path.join(tmp, "view-env.log");
    facts.current = hostFacts({ opencodeBin: fakeBin({ FAKE_V2_VIEW_ENV_LOG: viewLog }) });
    // The view is a pty, which spawns the real `ssh` found on PATH: a shim that runs the remote command words in a local shell.
    const shimDir = path.join(tmp, "shim");
    fs.mkdirSync(shimDir);
    // The values are baked in: the pty's own environment is the scoped allow-list, which holds none of the test's variables.
    const login = `PATH='${process.env.PATH ?? ""}' HOME='${hostHome()}' OPENAI_API_KEY=login-openai-key GH_TOKEN=login-gh-token OPENCODE_CONFIG_DIR=/operator/opencode XDG_CONFIG_HOME='${hoisted.login.XDG_CONFIG_HOME}'`;
    fs.writeFileSync(path.join(shimDir, "ssh"), `#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift 2\nexec env -i ${login} sh -c "$*"\n`, { mode: 0o755 });
    vi.stubEnv("PATH", `${shimDir}:${process.env.PATH}`);

    const pool = newPool();
    const engine = new OpencodeEngine({ mode: () => "server", servers: pool, remote: () => remote });
    const view = new OpencodeInteractiveEngine(engine, pool, { mode: () => "server", bin: () => facts.current!.opencodeBin, resolveMcp: () => MCP });
    const watching = view.subscribeWithSnapshot(SESSION, () => {}, () => {});
    watching.start();
    try {
      const run = await engine.run({ prompt: "build it", cwd: localStage, sessionId: SESSION, model: "mock/m1", resolvedMcp: MCP, ...target() });
      expect(run.error).toBeUndefined();
      view.ensureIdleSpawn(SESSION, { cwd: localStage, cols: 100, rows: 30, ...target() });
      for (let i = 0; i < 120 && !fs.existsSync(viewLog); i++) await new Promise((resolve) => setTimeout(resolve, 50));
      const seen = JSON.parse(fs.readFileSync(viewLog, "utf8").trim().split("\n")[0]!) as Record<string, string | null>;
      const dirs = pool.get(SESSION)!.scoped!.dirs;
      expect(seen).toMatchObject({
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_CLAUDE_CODE: "1",
        XDG_CONFIG_HOME: dirs.configHome,
        OPENCODE_TEST_HOME: dirs.home,
        OPENCODE_CONFIG_DIR: null,
        OPENAI_API_KEY: null,
        HUNDREDFOLD_DEPARTMENT: "lab",
      });
      expect(seen.HOME).toBe(hostHome());
    } finally {
      view.killAll();
      watching.unsubscribe();
      engine.killAll();
      vi.unstubAllEnvs();
    }
  });
});
