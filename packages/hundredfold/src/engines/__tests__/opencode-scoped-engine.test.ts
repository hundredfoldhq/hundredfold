import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A department-scoped session's opencode turn (D5, D4): it runs only in server mode, on OpenCode 2.0.32 or newer, here, in
 * the stage directory, and a server that cannot be used refuses the turn: it is never run as a plain `opencode run`.
 */

vi.mock("../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const scope = vi.hoisted(() => ({ spec: undefined as undefined | { department: string; stageDir: string; skills: string[] } }));
vi.mock("../opencode-scoped-session.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../opencode-scoped-session.js")>()),
  scopedOpencodeSpecFor: (id: string | undefined) => (id?.startsWith("scoped") ? scope.spec : undefined),
}));

import { OpencodeEngine } from "../opencode.js";
import { OpencodeServerPool, basicAuthHeader } from "../opencode-server.js";
import { OpencodeInteractiveEngine } from "../opencode-interactive.js";
import { scopedOpencodeDirsPath } from "../opencode-scoped.js";
import { clearOpencodeVersionCache } from "../../shared/opencode-bin-version.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import type { EngineRunOpts, ResolvedMcpConfig } from "../../shared/types.js";
import type { OpencodeMode } from "../../shared/config-types.js";

const FAKE_V2 = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-opencode-v2.mjs");
const made: string[] = [];
const pools: OpencodeServerPool[] = [];
const tmp = (): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scoped-engine-")));
  made.push(dir);
  return dir;
};

function fakeBin(knobs: Record<string, string> = {}): { bin: string; log: string } {
  const dir = tmp();
  const log = path.join(dir, "verbs.log");
  const exports = Object.entries({ FAKE_V2_VERSION: "2.0.32", HUNDREDFOLD_TEST_OWNER_PID: String(process.pid), FAKE_V2_LOG: log, ...knobs }).map(([k, v]) => `export ${k}='${v}'`).join("\n");
  const bin = path.join(dir, "opencode");
  fs.writeFileSync(bin, `#!/bin/sh\n${exports}\nexec "${process.execPath}" "${FAKE_V2}" "$@"\n`, { mode: 0o755 });
  return { bin, log };
}

const MCP = { mcpServers: { hundredfold: { command: "node", args: ["/opt/hundredfold/mcp.js"], env: { HUNDREDFOLD_SESSION_ID: "scoped-1" } } } } as ResolvedMcpConfig;

function engineOn(mode: OpencodeMode = "server"): { engine: OpencodeEngine; pool: OpencodeServerPool } {
  const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
  const pool = new OpencodeServerPool(lifecycle, { limits: () => ({}) });
  pools.push(pool);
  return { engine: new OpencodeEngine({ mode: () => mode, servers: pool }), pool };
}

let stage: string;
const turn = (bin: string, over: Partial<EngineRunOpts> = {}): EngineRunOpts => ({
  prompt: "build it", cwd: stage, sessionId: "scoped-1", bin, model: "opencode-go/deepseek-v4.1-flash", resolvedMcp: MCP, ...over,
});
const verbs = (log: string): string[] => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")[0]!) : []);

beforeEach(() => {
  clearOpencodeVersionCache();
  stage = tmp();
  fs.writeFileSync(path.join(stage, "CLAUDE.md"), "x\n");
  scope.spec = { department: "lab", stageDir: stage, skills: [] };
});

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.stopAll()));
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("a department-scoped opencode turn", () => {
  it("runs on its server, in the stage directory", async () => {
    const { bin } = fakeBin();
    const { engine, pool } = engineOn();
    const result = await engine.run(turn(bin));
    expect(result.error).toBeUndefined();
    expect(result.result).toContain("build it");
    expect(pool.get("scoped-1")?.scoped).toBeDefined();
  });

  it("holds its server's MCP set to the department's: the company's other servers never reach the staged config", async () => {
    const { bin } = fakeBin();
    const { engine, pool } = engineOn();
    const company = { command: "node", args: ["/opt/company/mcp.js"], env: { COMPANY_TOKEN: "do-not-leak" } };
    const mcp = { mcpServers: { ...MCP.mcpServers, "company-crm": company } } as unknown as ResolvedMcpConfig;
    expect((await engine.run(turn(bin, { resolvedMcp: mcp }))).error).toBeUndefined();
    const server = pool.get("scoped-1")!;
    const staged = await (await fetch(`${server.apiUrl}/test/info`, { headers: { authorization: basicAuthHeader(server.password) } })).json() as { config: { mcp: { servers: Record<string, unknown> } } };
    expect(Object.keys(staged.config.mcp.servers)).toEqual(["hundredfold"]);
    expect(JSON.stringify(staged.config)).not.toContain("do-not-leak");
  });

  it("is refused on a remote host in run mode too: the mode is read before the target", async () => {
    const { bin, log } = fakeBin();
    const result = await engineOn("run").engine.run(turn(bin, { remoteHost: "build-box", remoteCwd: "/work", remoteDepartment: "lab" }));
    expect(result.error).toMatch(/^This department-scoped session cannot start a turn: .*engines\.opencode\.mode: server/);
    expect(verbs(log)).toEqual([]);
  });

  it("is refused in run mode, with the reason, and nothing is started", async () => {
    const { bin, log } = fakeBin();
    const result = await engineOn("run").engine.run(turn(bin));
    expect(result.error).toMatch(/^This department-scoped session cannot start a turn: .*engines\.opencode\.mode: server/);
    expect(verbs(log)).toEqual([]);
  });

  it("is never run as a plain opencode run when the mode is flipped to run after the gate read it", async () => {
    const { bin, log } = fakeBin();
    const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
    const pool = new OpencodeServerPool(lifecycle, { limits: () => ({}) });
    pools.push(pool);
    // The first read (the gate's) says server, every later one (dispatch's) says run: the operator changed it in between.
    let reads = 0;
    const engine = new OpencodeEngine({ mode: () => (reads++ === 0 ? "server" : "run"), servers: pool });
    const result = await engine.run(turn(bin));
    expect(result.error).toMatch(/^This department-scoped session cannot start a turn: .*engines\.opencode\.mode: server/);
    expect(verbs(log)).not.toContain("run");
    expect(verbs(log)).not.toContain("serve");
  });

  it("is interrupted while the gate probes the binary's version: nothing is started", async () => {
    const { bin, log } = fakeBin();
    const { engine } = engineOn();
    const running = engine.run(turn(bin));
    engine.kill("scoped-1", "Interrupted by test");
    const result = await running;
    expect(result.error).toBe("Interrupted by test");
    expect(verbs(log).filter((verb) => verb === "serve" || verb === "run")).toEqual([]);
  });

  it("is refused on a binary below 2.0.32, whatever 1.x or 2.x it is", async () => {
    for (const version of ["2.0.31", "2.0.28"]) {
      clearOpencodeVersionCache();
      const { bin, log } = fakeBin({ FAKE_V2_VERSION: version, FAKE_V2_CLI_VERSION: version });
      const result = await engineOn().engine.run(turn(bin));
      expect(result.error).toMatch(new RegExp(`cannot start a turn: opencode ${version.replaceAll(".", "\\.")} is older than 2\\.0\\.32`));
      expect(verbs(log).filter((verb) => verb === "serve" || verb === "run")).toEqual([]);
    }
  });

  it("is refused on a remote host whose target does not name its department, and outside the stage directory", async () => {
    const { bin, log } = fakeBin();
    const remote = await engineOn().engine.run(turn(bin, { remoteHost: "build-box", remoteCwd: "/work" }));
    expect(remote.error).toMatch(/cannot start a turn: its remote target does not name the session's department/);
    const other = await engineOn().engine.run(turn(bin, { remoteHost: "build-box", remoteCwd: "/work", remoteDepartment: "elsewhere" }));
    expect(other.error).toMatch(/cannot start a turn: its remote target does not name the session's department/);
    expect(verbs(log)).toEqual([]);
    const elsewhere = await engineOn().engine.run(turn(bin, { cwd: tmp() }));
    expect(elsewhere.error).toMatch(/cannot start a turn: it is not running in the department's stage directory/);
  });

  it("is refused, and never run as a plain opencode run, when its server loaded something outside the department's set", async () => {
    const { bin, log } = fakeBin({ FAKE_V2_EXTRA_MCP: '["company-secret"]' });
    const { engine, pool } = engineOn();
    const result = await engine.run(turn(bin));
    expect(result.error).toMatch(/^This department-scoped session cannot start a turn: a department-scoped opencode session cannot use this server: it loaded something outside the department's set: it loaded the MCP server "company-secret"/);
    expect(verbs(log)).not.toContain("run");
    expect(pool.hasServer("scoped-1")).toBe(false);
  });

  it("is refused on a server it already ran on, before the message is posted, once a signed-in organisation's configuration has arrived", async () => {
    const late = path.join(tmp(), "late.json");
    const { bin, log } = fakeBin({ FAKE_V2_LATE_CONFIG: late });
    const { engine, pool } = engineOn();
    const first = await engine.run(turn(bin));
    expect(first.error).toBeUndefined();
    const server = pool.get("scoped-1")!;

    // The whole of what 2.6 lists for an organisation that has only instructions.
    fs.writeFileSync(late, JSON.stringify([{ type: "document", info: {} }]));
    const second = await engine.run(turn(bin, { prompt: "and again", resumeSessionId: first.sessionId }));
    expect(second.error).toMatch(/cannot start a turn: .*outside the department's set: it loaded a configuration with no path .*, which is empty/);
    expect(server.exited).toBe(true);
    expect(pool.hasServer("scoped-1")).toBe(false);
    expect(verbs(log)).not.toContain("run");
    expect(verbs(log).filter((verb) => verb === "serve")).toHaveLength(1);

    // Its hold went with the server: once the organisation is gone the next turn runs, on a server of its own.
    fs.rmSync(late);
    const third = await engine.run(turn(bin, { prompt: "once more" }));
    expect(third.error).toBeUndefined();
    expect(third.result).toContain("once more");
  });

  it("keeps running when an MCP server the department has offers a skill after the first turn", async () => {
    const late = path.join(tmp(), "late.json");
    const { bin } = fakeBin({ FAKE_V2_LATE_SKILLS: late });
    const { engine, pool } = engineOn();
    const first = await engine.run(turn(bin));
    const server = pool.get("scoped-1");
    fs.writeFileSync(late, JSON.stringify([{ id: "hundredfold:late", path: "skill://late/SKILL.md" }]));
    const second = await engine.run(turn(bin, { prompt: "and again", resumeSessionId: first.sessionId }));
    expect(second.error).toBeUndefined();
    expect(pool.get("scoped-1")).toBe(server);
  });

  it("is refused, not run plain, when its server would not start at all", async () => {
    const { bin, log } = fakeBin({ FAKE_V2_SERVE_FAIL: "1" });
    const result = await engineOn().engine.run(turn(bin));
    expect(result.error).toMatch(/cannot start a turn: its opencode server did not start, and a department-scoped turn never runs as a plain opencode run\.$/);
    expect(verbs(log)).not.toContain("run");
  });

  it("does not touch an unscoped session on the same engine: it still runs plain when its server will not start", async () => {
    const { bin, log } = fakeBin({ FAKE_V2_SERVE_FAIL: "1" });
    const result = await engineOn().engine.run(turn(bin, { sessionId: "plain-1" }));
    expect(result.error ?? "").not.toMatch(/department-scoped/);
    expect(verbs(log)).toContain("run");
  });
});

describe.skipIf(process.platform === "win32")("a department-scoped session's terminal view", () => {
  it("attaches from the same folders its server started from, with discovery off and no inherited provider key", async () => {
    vi.stubEnv("OPENAI_API_KEY", "gateway-provider-key");
    vi.stubEnv("OPENCODE_CONFIG_DIR", "/operator/opencode");
    const viewLog = path.join(tmp(), "view-env.log");
    const { bin } = fakeBin({ FAKE_V2_VIEW_ENV_LOG: viewLog });
    const { engine, pool } = engineOn();
    const view = new OpencodeInteractiveEngine(engine, pool, { mode: () => "server", bin: () => bin, resolveMcp: () => MCP });
    const watching = view.subscribeWithSnapshot("scoped-1", () => {}, () => {});
    watching.start();
    try {
      expect((await engine.run(turn(bin))).error).toBeUndefined();
      view.ensureIdleSpawn("scoped-1", { cwd: stage, cols: 100, rows: 30 });
      for (let i = 0; i < 100 && !fs.existsSync(viewLog); i++) await new Promise((r) => setTimeout(r, 50));
      const seen = JSON.parse(fs.readFileSync(viewLog, "utf8").trim().split("\n")[0]!) as Record<string, string | null>;
      expect(seen).toMatchObject({
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_CLAUDE_CODE: "1",
        XDG_CONFIG_HOME: path.join(scopedOpencodeDirsPath("scoped-1"), "config"),
        OPENCODE_TEST_HOME: path.join(scopedOpencodeDirsPath("scoped-1"), "home"),
        OPENCODE_CONFIG_DIR: null,
        OPENAI_API_KEY: null,
      });
    } finally {
      view.killAll();
      watching.unsubscribe();
      engine.killAll();
      vi.unstubAllEnvs();
    }
  });
});

describe.skipIf(process.platform === "win32")("a message from the composer of a department-scoped session's terminal", () => {
  const posted: string[] = [];
  let slowFirstRead = false;

  /** A terminal on the session's server, with what it shows; `withSession`: a turn has already made the opencode session. */
  async function terminal(knobs: Record<string, string>, withSession: boolean) {
    const { bin } = fakeBin({ FAKE_V2_VIEW_ENV_LOG: path.join(tmp(), "view.log"), ...knobs });
    const { engine, pool } = engineOn();
    const view = new OpencodeInteractiveEngine(engine, pool, { mode: () => "server", bin: () => bin, resolveMcp: () => MCP });
    const shown: string[] = [];
    const watching = view.subscribeWithSnapshot("scoped-1", (data) => shown.push(data.toString()), (event) => shown.push(JSON.stringify(event)));
    watching.start();
    if (withSession) expect((await engine.run(turn(bin))).error).toBeUndefined();
    view.ensureIdleSpawn("scoped-1", { cwd: stage, cols: 200, rows: 30 });
    await vi.waitFor(() => expect(view.hasWarmPty("scoped-1")).toBe(true), 10_000);
    const close = (): void => { view.killAll(); watching.unsubscribe(); engine.killAll(); };
    return { view, server: pool.get("scoped-1")!, screen: () => shown.join(""), close };
  }

  beforeEach(() => {
    posted.length = 0;
    slowFirstRead = false;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (async (url, init) => {
      if (slowFirstRead && String(url).endsWith("/api/config")) {
        slowFirstRead = false;
        await new Promise((r) => setTimeout(r, 300));
      }
      if (init?.method === "POST" && String(url).endsWith("/prompt")) posted.push((JSON.parse(String(init.body)) as { text: string }).text);
      return await real(url, init);
    }) as typeof fetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([["the first, which is typed into the terminal", false], ["a later one, which is posted", true]])("is not sent once an organisation's configuration has arrived: %s", async (_which, withSession) => {
    const late = path.join(tmp(), "late.json");
    const t = await terminal({ FAKE_V2_LATE_CONFIG: late }, withSession);
    try {
      posted.length = 0;
      fs.writeFileSync(late, JSON.stringify([{ type: "document", info: { agents: {} } }]));
      t.view.writeStdin("scoped-1", "COMPOSER_TEXT");
      await vi.waitFor(() => expect(t.server.exited).toBe(true), 10_000);
      await vi.waitFor(() => expect(t.screen()).toContain("could not send the prompt: a department-scoped opencode session cannot use this server"));
      expect(posted).toEqual([]);
      expect(t.screen()).not.toContain("COMPOSER_TEXT");
    } finally {
      t.close();
    }
  });

  it("is typed into the terminal when nothing has arrived and there is no opencode session yet", async () => {
    const t = await terminal({}, false);
    try {
      t.view.writeStdin("scoped-1", "COMPOSER_TEXT");
      await vi.waitFor(() => expect(t.screen()).toContain("COMPOSER_TEXT"));
    } finally {
      t.close();
    }
  });

  it("arrives in the order it was typed, however long each read-back takes", async () => {
    const t = await terminal({}, true);
    try {
      posted.length = 0;
      slowFirstRead = true;
      for (const text of ["delete the old file", "now recreate it"]) t.view.writeStdin("scoped-1", text);
      await vi.waitFor(() => expect(posted).toEqual(["delete the old file", "now recreate it"]), 5_000);
    } finally {
      t.close();
    }
  });

  it("is judged by the skills the department lists now, not those it listed when the server started", async () => {
    const late = path.join(tmp(), "late.json");
    const t = await terminal({ FAKE_V2_LATE_SKILLS: late }, true);
    try {
      posted.length = 0;
      fs.writeFileSync(late, JSON.stringify([{ id: "added", path: path.join(stage, ".claude", "skills", "added", "SKILL.md") }]));
      scope.spec = { ...scope.spec!, skills: ["added"] };
      t.view.writeStdin("scoped-1", "after adding it");
      await vi.waitFor(() => expect(posted).toEqual(["after adding it"]), 5_000);
      expect(t.server.exited).toBe(false);
      scope.spec = { ...scope.spec!, skills: [] };
      t.view.writeStdin("scoped-1", "after taking it away");
      await vi.waitFor(() => expect(t.server.exited).toBe(true), 10_000);
      expect(posted).toEqual(["after adding it"]);
    } finally {
      t.close();
    }
  });
});
