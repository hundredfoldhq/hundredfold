import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A department-scoped opencode server through the pool, against the fake OpenCode servers (real processes): what it is
 * started with (staged config, environment, config farm), what is read back before it is used, and what refuses it.
 * The real binary's version of the same is opencode-scoped-live.test.ts (gated).
 */

vi.mock("../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { OpencodeServerPool, ScopedServerRefusal, basicAuthHeader, serverFingerprint, type OpencodeServerSpec } from "../opencode-server.js";
import { clearOpencodeVersionCache } from "../../shared/opencode-bin-version.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { scopedOpencodeDirsPath } from "../opencode-scoped.js";
import type { ResolvedMcpConfig } from "../../shared/types.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const FAKE_V2 = path.join(FIXTURES, "fake-opencode-v2.mjs");
const FAKE_V1 = path.join(FIXTURES, "fake-opencode.mjs");

const made: string[] = [];
const pools: OpencodeServerPool[] = [];
const ids: string[] = [];
const tmp = (): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scoped-server-")));
  made.push(dir);
  return dir;
};

/** The fake OpenCode 2 server behind a wrapper that sets its own knobs: a scoped server's environment is an allow-list, so a knob in the test's environment would not reach it. */
function fakeBin(knobs: Record<string, string> = {}): string {
  const file = path.join(tmp(), "opencode");
  const exports = Object.entries({ FAKE_V2_VERSION: "2.0.32", HUNDREDFOLD_TEST_OWNER_PID: String(process.pid), ...knobs }).map(([k, v]) => `export ${k}='${v}'`).join("\n");
  fs.writeFileSync(file, `#!/bin/sh\n${exports}\nexec "${process.execPath}" "${FAKE_V2}" "$@"\n`, { mode: 0o755 });
  return file;
}

const MCP = {
  mcpServers: {
    hundredfold: { command: "node", args: ["/opt/hundredfold/mcp.js"], env: { HUNDREDFOLD_SESSION_ID: "scoped-1" } },
  },
} as ResolvedMcpConfig;

function stageDir(): string {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "department instructions\n");
  fs.mkdirSync(path.join(dir, ".claude", "skills", "triage"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".claude", "skills", "triage", "SKILL.md"), "---\nname: triage\ndescription: t\n---\n");
  return dir;
}

function specFor(bin: string, stage: string, over: Partial<OpencodeServerSpec> = {}): OpencodeServerSpec {
  return { cwd: stage, bin, resolvedMcp: MCP, scoped: { department: "lab", stageDir: stage, skills: ["triage"] }, ...over };
}

function newPool(): OpencodeServerPool {
  const lifecycle = new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false });
  const pool = new OpencodeServerPool(lifecycle, { limits: () => ({}) });
  pools.push(pool);
  return pool;
}

async function start(pool: OpencodeServerPool, id: string, spec: OpencodeServerSpec) {
  ids.push(id);
  return await pool.acquire(id, spec);
}

async function info(pool: OpencodeServerPool, id: string): Promise<{ env: Record<string, string | null>; config: any; cwd: string }> {
  const server = pool.get(id)!;
  const res = await fetch(`${server.apiUrl}/test/info`, { headers: { authorization: basicAuthHeader(server.password) } });
  return await res.json() as { env: Record<string, string | null>; config: any; cwd: string };
}

beforeEach(() => {
  clearOpencodeVersionCache();
  const config = tmp();
  fs.mkdirSync(path.join(config, "git"));
  fs.writeFileSync(path.join(config, "git", "config"), "[user]\n");
  fs.mkdirSync(path.join(config, "opencode"));
  fs.writeFileSync(path.join(config, "opencode", "opencode.json"), "{}");
  vi.stubEnv("XDG_CONFIG_HOME", config);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(pools.splice(0).map((pool) => pool.stopAll()));
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  ids.length = 0;
});

describe.skipIf(process.platform === "win32")("a scoped server's staging", () => {
  it("is given the stage directory's files by path, the MCP set it was handed, and an environment with discovery off", async () => {
    vi.stubEnv("OPENCODE_CONFIG_DIR", "/operator/opencode");
    vi.stubEnv("OPENCODE_PERMISSION", '{"*":"allow"}');
    vi.stubEnv("OPENCODE_CONFIG_CONTENT", '{"permission":{"bash":"allow"}}');
    const stage = stageDir();
    const pool = newPool();

    await start(pool, "scoped-1", specFor(fakeBin(), stage));
    const { env, config, cwd } = await info(pool, "scoped-1");

    expect(config.instructions).toEqual([path.join(stage, "CLAUDE.md")]);
    expect(config.skills).toEqual([path.join(stage, ".claude", "skills")]);
    expect(Object.keys(config.mcp.servers)).toEqual(["hundredfold"]);
    expect(cwd).toBe(stage);
    expect(env).toMatchObject({ OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_CONFIG_DIR: null, OPENCODE_PERMISSION: null });
    expect(env.XDG_CONFIG_HOME).toBe(path.join(scopedOpencodeDirsPath("scoped-1"), "config"));
    expect(env.OPENCODE_TEST_HOME).toBe(path.join(scopedOpencodeDirsPath("scoped-1"), "home"));
    // HOME and the data home are the real ones; the inline config is Hundredfold's alone.
    expect(env.HOME).toBe(process.env.HOME);
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({ permission: { subagent: "deny", task: "deny" } });
  });

  it("keeps the config home's other entries for the agent's own tools, holds none of opencode's, and removes the folders with the server", async () => {
    const stage = stageDir();
    const pool = newPool();
    await start(pool, "scoped-1", specFor(fakeBin(), stage));
    const farm = path.join(scopedOpencodeDirsPath("scoped-1"), "config");

    expect(fs.readFileSync(path.join(farm, "git", "config"), "utf8")).toBe("[user]\n");
    expect(fs.readdirSync(path.join(farm, "opencode"))).toEqual([]);
    expect(fs.readdirSync(path.join(scopedOpencodeDirsPath("scoped-1"), "home"))).toEqual([]);

    await pool.stop("scoped-1");
    expect(fs.existsSync(scopedOpencodeDirsPath("scoped-1"))).toBe(false);
  });

  it("does not inherit the gateway's provider keys, as an unscoped server does", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "gateway-secret");
    const stage = stageDir();
    const pool = newPool();
    await start(pool, "scoped-1", specFor(fakeBin(), stage));
    await start(pool, "plain-1", { cwd: stage, bin: fakeBin(), resolvedMcp: MCP });

    expect((await info(pool, "scoped-1")).env.ANTHROPIC_API_KEY).toBeNull();
    expect((await info(pool, "plain-1")).env.ANTHROPIC_API_KEY).toBe("gateway-secret");
  });

  it("a server for a scope is not a server without one, nor one for other skills", () => {
    const stage = stageDir();
    const bin = fakeBin();
    const scoped = serverFingerprint(specFor(bin, stage));
    expect(scoped).not.toBe(serverFingerprint(specFor(bin, stage, { scoped: undefined })));
    expect(scoped).not.toBe(serverFingerprint(specFor(bin, stage, { scoped: { department: "lab", stageDir: stage, skills: [] } })));
    expect(scoped).not.toBe(serverFingerprint(specFor(bin, stage, { scoped: { department: "other", stageDir: stage, skills: ["triage"] } })));
    expect(scoped).toBe(serverFingerprint(specFor(bin, stage)));
  });
});

describe.skipIf(process.platform === "win32")("the read-back before a scoped server is used", () => {
  const refused = async (knobs: Record<string, string>): Promise<{ error: unknown; pool: OpencodeServerPool }> => {
    const stage = stageDir();
    const pool = newPool();
    const error = await start(pool, "scoped-1", specFor(fakeBin(knobs), stage)).catch((err: unknown) => err);
    return { error, pool };
  };

  it("lets a server that loaded exactly the department's set through", async () => {
    const stage = stageDir();
    const pool = newPool();
    const server = await start(pool, "scoped-1", specFor(fakeBin(), stage));
    expect(server.ready).toBe(true);
    expect(pool.get("scoped-1")).toBe(server);
  });

  it.each([
    ["an MCP server the department does not list", { FAKE_V2_EXTRA_MCP: '["company-secret"]' }, /MCP server "company-secret"/],
    ["a skill from outside the stage directory", { FAKE_V2_EXTRA_SKILL: '{"id":"home-skill","path":"/home/someone/.claude/skills/home-skill/SKILL.md"}' }, /skill "home-skill" from \/home\/someone/],
    ["a built-in skill that is not one of opencode's", { FAKE_V2_EXTRA_SKILL: '{"id":"deploy","path":"/builtin/deploy.md"}' }, /built-in skill "deploy"/],
    ["configuration from above the stage directory", { FAKE_V2_EXTRA_CONFIG: '[{"type":"document","path":"/srv/company/opencode.json"}]' }, /configuration from \/srv\/company\/opencode\.json/],
    ["inline configuration that is not Hundredfold's deny rules", { FAKE_V2_EXTRA_CONFIG: '[{"type":"document","info":{"mcp":{"servers":{"x":{}}}}}]' }, /a configuration with no path .*, which sets: mcp$/],
    ["a plugin Hundredfold did not stage", { FAKE_V2_EXTRA_PLUGIN: '[{"id":"company-plugin","source":{"type":"package","target":"file:/srv/company/plugin"}}]' }, /plugin "company-plugin"/],
    ["something it cannot read back", { FAKE_V2_READBACK_FAIL: "1" }, /could not be read back/],
  ])("refuses, and stops, a server that loaded %s", async (_what, knobs, reason) => {
    const { error, pool } = await refused(knobs);
    expect(error).toBeInstanceOf(ScopedServerRefusal);
    expect((error as Error).message).toMatch(reason);
    expect(pool.get("scoped-1")).toBeUndefined();
    expect(pool.hasServer("scoped-1")).toBe(false);
    expect(fs.existsSync(scopedOpencodeDirsPath("scoped-1"))).toBe(false);
  });

  /** The next `GET /api/config` answers 503, once. */
  const failOneRead = (): void => {
    const real = globalThis.fetch;
    let failed = false;
    vi.stubGlobal("fetch", (async (url, init) => {
      if (failed || !String(url).endsWith("/api/config")) return await real(url, init);
      failed = true;
      return new Response("busy", { status: 503 });
    }) as typeof fetch);
  };

  it("starts one fresh server for a turn when the running one does not say what it has loaded", async () => {
    const spec = specFor(fakeBin(), stageDir());
    const pool = newPool();
    const first = await start(pool, "scoped-1", spec);
    pool.release("scoped-1");
    failOneRead();
    try {
      const second = await pool.acquire("scoped-1", spec);
      expect(second).not.toBe(first);
      expect(first.exited).toBe(true);
      expect(pool.holdCount("scoped-1")).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not send a composer message a server's answer is missing for, says so, and keeps the server for the next one", async () => {
    const pool = newPool();
    const server = await start(pool, "scoped-1", specFor(fakeBin(), stageDir()));
    failOneRead();
    try {
      await expect(pool.readBackBeforeMessage("scoped-1")).rejects.toThrow(/cannot use this server: what it has loaded could not be read back$/);
      expect(server.exited).toBe(false);
      await expect(pool.readBackBeforeMessage("scoped-1")).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not read an unscoped server back: its own loads are the operator's to choose", async () => {
    const stage = stageDir();
    const pool = newPool();
    const server = await start(pool, "plain-1", { cwd: stage, bin: fakeBin({ FAKE_V2_EXTRA_MCP: '["anything"]' }), resolvedMcp: MCP });
    expect(server.ready).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("what a scoped server may run on", () => {
  it("refuses an OpenCode 2 release below the verified one, and a 1.x one, with the reason", async () => {
    const stage = stageDir();
    const pool = newPool();
    const old = await start(pool, "scoped-1", specFor(fakeBin({ FAKE_V2_VERSION: "2.0.31" }), stage)).catch((err: unknown) => err);
    expect(old).toBeInstanceOf(ScopedServerRefusal);
    expect((old as Error).message).toMatch(/older than 2\.0\.32/);
    expect(pool.hasServer("scoped-1")).toBe(false);

    const one = await start(newPool(), "scoped-2", specFor(FAKE_V1, stage)).catch((err: unknown) => err);
    expect(one).toBeInstanceOf(ScopedServerRefusal);
    expect((one as Error).message).toMatch(/1\.x release/);
  });

  it("refuses a remote target that does not name the session's department: it would be staged as an unscoped remote session", async () => {
    const stage = stageDir();
    for (const over of [{}, { remoteDepartment: "elsewhere" }]) {
      const refusal = await start(newPool(), "scoped-1", specFor(fakeBin(), stage, { remoteHost: "build-box", remoteCwd: "/work", ...over })).catch((err: unknown) => err);
      expect(refusal).toBeInstanceOf(ScopedServerRefusal);
      expect((refusal as Error).message).toMatch(/remote target does not name the session's department/);
    }
  });
});
