import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanEnv, localOpencodeLaunch, opencodeDiscoveryEnv, opencodeProcessEnv } from "../opencode-launch.js";
import { cleanupOpencodeSessionConfig } from "../opencode-mcp.js";
import { discoverOpencodeModels } from "../../shared/opencode-discovery.js";
import type { HundredfoldConfig } from "../../shared/config-types.js";
import type { EngineRunOpts } from "../../shared/types.js";

/**
 * The env the opencode engine hands its child.
 *
 * A gateway started from inside an opencode session — or restarted as that
 * session's child (`hundredfold restart`) — carries the parent's `OPENCODE_CONFIG`,
 * which names the OTHER session's staged MCP config, plus that server's
 * password and pid. `cleanEnv` has to drop them: a turn that stages no config
 * of its own must leave opencode's own config alone, not silently load a
 * sibling's. `vi.stubEnv` runs after vitest.setup's LEAKY_ENV_VARS scrub, so
 * these assertions observe the engine, not the test runner's env.
 */
const PARENT = {
  OPENCODE: "1",
  OPENCODE_CONFIG: "/parent/session/tmp/opencode.json",
  OPENCODE_PID: "4242",
  OPENCODE_SERVER_PASSWORD: "from-parent",
} as const;

function baseOpts(over: Partial<EngineRunOpts> = {}): EngineRunOpts {
  return {
    prompt: "build it",
    cwd: process.cwd(),
    sessionId: "sess-B",
    bin: "opencode",
    model: "opencode-go/deepseek-v4.1-flash",
    ...over,
  };
}

describe("cleanEnv — opencode's inherited session env", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("drops the parent session's config, password and pid, then stamps its own", () => {
    for (const [key, value] of Object.entries(PARENT)) vi.stubEnv(key, value);

    const env = cleanEnv("sess-B", { disableFff: true });

    for (const key of Object.keys(PARENT)) expect(env[key], key).toBeUndefined();
    expect(env.HUNDREDFOLD_SESSION_ID).toBe("sess-B");
    // Set AFTER the scrub, so it survives.
    expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
  });

  it("keeps the operator's own OPENCODE_* settings", () => {
    vi.stubEnv("OPENCODE_CONFIG_DIR", "/home/me/.config/opencode");
    vi.stubEnv("OPENCODE_CONFIG", PARENT.OPENCODE_CONFIG);

    const env = cleanEnv("sess-B", { disableFff: true });

    expect(env.OPENCODE_CONFIG_DIR).toBe("/home/me/.config/opencode");
    expect(env.OPENCODE_CONFIG).toBeUndefined();
  });
});

describe("localOpencodeLaunch — a staged config wins over an inherited one", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("stages its own file, with only the command policy, for a session with no MCP servers", () => {
    vi.stubEnv("OPENCODE_CONFIG", PARENT.OPENCODE_CONFIG);

    const plan = localOpencodeLaunch(baseOpts(), "sess-B", { disableFff: true });
    try {
      expect(plan.env.OPENCODE_CONFIG).toBeDefined();
      expect(plan.env.OPENCODE_CONFIG).not.toBe(PARENT.OPENCODE_CONFIG);
      expect(JSON.parse(fs.readFileSync(plan.env.OPENCODE_CONFIG!, "utf8"))).toMatchObject({ plugin: [expect.stringMatching(/command-policy\/v1\.js$/)] });
    } finally {
      cleanupOpencodeSessionConfig(plan.configHandle);
    }
  });

  it("sets the session's own staged path when it has servers", () => {
    vi.stubEnv("OPENCODE_CONFIG", PARENT.OPENCODE_CONFIG);

    const plan = localOpencodeLaunch(
      baseOpts({ resolvedMcp: { mcpServers: { hundredfold: { command: "node", args: ["server.js"] } } } as never }),
      "sess-B",
      { disableFff: true },
    );

    expect(plan.configHandle?.staged).toBe(true);
    expect(plan.env.OPENCODE_CONFIG).toBe(plan.configHandle?.staged ? plan.configHandle.configPath : undefined);
    expect(plan.env.OPENCODE_CONFIG).not.toBe(PARENT.OPENCODE_CONFIG);
  });
});

describe("OPENCODE_DISABLE_FFF", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is set when disableFff is on and not when it is off", () => {
    expect(opencodeProcessEnv({ disableFff: true })).toEqual({ OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_FFF: "1" });
    expect(opencodeProcessEnv({ disableFff: false })).toEqual({ OPENCODE_DISABLE_AUTOUPDATE: "1" });
  });

  it("reaches a local run's env only when on", () => {
    expect(localOpencodeLaunch(baseOpts(), "sess-B", { disableFff: true }).env.OPENCODE_DISABLE_FFF).toBe("1");
    expect(localOpencodeLaunch(baseOpts(), "sess-B", { disableFff: false }).env.OPENCODE_DISABLE_FFF).toBeUndefined();
  });

  it("is not stripped from the gateway's own environment when off", () => {
    vi.stubEnv("OPENCODE_DISABLE_FFF", "1");

    expect(cleanEnv("sess-B", { disableFff: false }).OPENCODE_DISABLE_FFF).toBe("1");
  });
});

describe("opencodeDiscoveryEnv", () => {
  afterEach(() => vi.unstubAllEnvs());

  const cfg = (disableFff?: boolean) => ({ engines: { opencode: disableFff === undefined ? {} : { disableFff } } }) as unknown as HundredfoldConfig;

  it("carries OPENCODE_DISABLE_FFF by default and when on, and omits it when off", () => {
    expect(opencodeDiscoveryEnv(cfg()).OPENCODE_DISABLE_FFF).toBe("1");
    expect(opencodeDiscoveryEnv(cfg(true)).OPENCODE_DISABLE_FFF).toBe("1");
    expect(opencodeDiscoveryEnv(cfg(false)).OPENCODE_DISABLE_FFF).toBeUndefined();
  });

  it("scrubs a parent session's opencode env and names no session", () => {
    for (const [key, value] of Object.entries(PARENT)) vi.stubEnv(key, value);
    vi.stubEnv("HUNDREDFOLD_SESSION_ID", "parent-session");
    const env = opencodeDiscoveryEnv(cfg());
    for (const key of Object.keys(PARENT)) expect(env[key]).toBeUndefined();
    expect(env.HUNDREDFOLD_SESSION_ID).toBeUndefined();
  });

  it("reaches the process a discovery run spawns", async () => {
    // The gateway's own env lacks the flag: only the engine's env can supply it.
    vi.stubEnv("OPENCODE_DISABLE_FFF", "");
    delete process.env.OPENCODE_DISABLE_FFF;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-discovery-env-"));
    try {
      const log = path.join(dir, "fff.log");
      const bin = path.join(dir, "opencode");
      fs.writeFileSync(bin, `#!/bin/sh\necho "\${OPENCODE_DISABLE_FFF-unset}" >> "${log}"\necho opencode/alpha\n`, { mode: 0o755 });
      const seen = async (config: HundredfoldConfig) => {
        fs.rmSync(log, { force: true });
        await discoverOpencodeModels(bin, { env: opencodeDiscoveryEnv(config) });
        return fs.readFileSync(log, "utf8").trim();
      };
      expect(await seen(cfg())).toBe("1");
      expect(await seen(cfg(false))).toBe("unset");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
