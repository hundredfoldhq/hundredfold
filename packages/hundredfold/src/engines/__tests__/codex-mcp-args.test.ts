import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  codexMcpConfigArgs,
  prepareCodexSessionHome,
  removeCodexSessionHome,
  buildCodexFreshArgs,
  buildCodexResumeArgs,
  codexChildEnv,
  realCodexHome,
} from "../codex.js";
import type { ResolvedMcpConfig, EngineRunOpts } from "../../shared/types.js";
import { expectPosixMode } from "../../shared/test-support/posix-mode.js";

const CAPABILITY = "cap-SUPER-SECRET-do-not-leak-123";

/** A resolved-MCP payload with the builtin hundredfold server carrying a capability. */
function hundredfoldResolvedWithCapability(capability = CAPABILITY): ResolvedMcpConfig {
  return {
    mcpServers: {
      hundredfold: {
        command: "/usr/bin/node",
        args: ["/abs/dist/src/mcp/server-entry.js"],
        env: {
          HUNDREDFOLD_GATEWAY_URL: "http://127.0.0.1:7801",
          HUNDREDFOLD_SESSION_ID: "sess-1",
          HUNDREDFOLD_HOME: "/home/u/.hundredfold",
          HUNDREDFOLD_SESSION_CAPABILITY: capability,
        },
      },
    },
  };
}

function baseOpts(over: Partial<EngineRunOpts> = {}): EngineRunOpts {
  return { sessionId: "sess-1", prompt: "hi", ...over } as EngineRunOpts;
}

/**
 * GRS-012b — Codex is the first non-Claude consumer of the wave-30 `resolvedMcp`
 * payload. These tests pin the `-c mcp_servers.*` overrides the adapter emits so a
 * spawned `codex exec` attaches the hundredfold server per-session without touching the
 * operator's global ~/.codex/config.toml — and, critically, that NO secret is
 * serialized into argv.
 */

describe("codexMcpConfigArgs", () => {
  it("emits nothing when there is no resolved MCP config", () => {
    expect(codexMcpConfigArgs(undefined)).toEqual([]);
    expect(codexMcpConfigArgs({ mcpServers: {} })).toEqual([]);
  });

  it("emits command + args -c overrides for a stdio server", () => {
    const resolved: ResolvedMcpConfig = {
      mcpServers: {
        hundredfold: { command: "/usr/bin/node", args: ["/abs/dist/src/mcp/server-entry.js"] },
      },
    };
    const args = codexMcpConfigArgs(resolved);
    expect(args).toEqual([
      "-c",
      'mcp_servers.hundredfold.command="/usr/bin/node"',
      "-c",
      'mcp_servers.hundredfold.args=["/abs/dist/src/mcp/server-entry.js"]',
    ]);
  });

  it("emits the non-secret env as a TOML inline table when present", () => {
    const resolved: ResolvedMcpConfig = {
      mcpServers: {
        hundredfold: {
          command: "/usr/bin/node",
          args: ["/abs/entry.js"],
          env: { HUNDREDFOLD_GATEWAY_URL: "http://127.0.0.1:7788" },
        },
      },
    };
    const args = codexMcpConfigArgs(resolved);
    expect(args).toContain("-c");
    expect(args).toContain('mcp_servers.hundredfold.env={HUNDREDFOLD_GATEWAY_URL="http://127.0.0.1:7788"}');
  });

  it("DROPS non-allowlisted (secret) env keys from argv — only HUNDREDFOLD_GATEWAY_URL is emitted", () => {
    // A custom/search server whose env carries a resolved secret must NOT leak it
    // into the world-readable process argv; only the non-secret gateway URL passes.
    const resolved: ResolvedMcpConfig = {
      mcpServers: {
        search: {
          command: "npx",
          args: ["-y", "brave-search-mcp"],
          env: { BRAVE_API_KEY: "sk-super-secret", HUNDREDFOLD_GATEWAY_URL: "http://127.0.0.1:7777" },
        },
      },
    };
    const joined = codexMcpConfigArgs(resolved).join(" ");
    expect(joined).not.toContain("sk-super-secret");
    expect(joined).not.toContain("BRAVE_API_KEY");
    // The command/args still emit; only the URL survives in env.
    expect(joined).toContain('mcp_servers.search.command="npx"');
    expect(joined).toContain('mcp_servers.search.env={HUNDREDFOLD_GATEWAY_URL="http://127.0.0.1:7777"}');
  });

  it("emits no env clause at all when a server has only secret (non-allowlisted) env", () => {
    const resolved: ResolvedMcpConfig = {
      mcpServers: { custom: { command: "run", args: [], env: { TOKEN: "leak-me" } } },
    };
    const joined = codexMcpConfigArgs(resolved).join(" ");
    expect(joined).not.toContain("leak-me");
    expect(joined).not.toContain(".env=");
  });

  it("does NOT serialize a bearer token — only what the resolver put in env reaches argv", () => {
    // The resolver never places the token in server.env; assert the emit path
    // itself carries nothing token-shaped for the hundredfold server's real (URL-only) env.
    const resolved: ResolvedMcpConfig = {
      mcpServers: {
        hundredfold: { command: "node", args: ["/e.js"], env: { HUNDREDFOLD_GATEWAY_URL: "http://127.0.0.1:7777" } },
      },
    };
    const joined = codexMcpConfigArgs(resolved).join(" ");
    expect(joined).not.toMatch(/TOKEN/i);
    expect(joined).not.toMatch(/authorization/i);
  });

  it("skips URL-based (non-stdio) servers this slice", () => {
    const resolved: ResolvedMcpConfig = {
      // Cast: a URL server has no `command`; the emitter must skip it.
      mcpServers: { remote: { type: "sse", url: "http://example/mcp" } as never },
    };
    expect(codexMcpConfigArgs(resolved)).toEqual([]);
  });

  it("handles multiple stdio servers independently", () => {
    const resolved: ResolvedMcpConfig = {
      mcpServers: {
        hundredfold: { command: "node", args: ["/j.js"] },
        search: { command: "npx", args: ["-y", "brave-search-mcp"] },
      },
    };
    const args = codexMcpConfigArgs(resolved);
    expect(args).toContain('mcp_servers.hundredfold.command="node"');
    expect(args).toContain('mcp_servers.search.command="npx"');
    expect(args).toContain('mcp_servers.search.args=["-y","brave-search-mcp"]');
  });
});

/**
 * BUG-1 fix — Codex 0.141 dropped the legacy `profile` config key, so `codex exec
 * resume` cannot layer a `--profile` file and MCP was lost after resume. The fix
 * unifies fresh + resume onto ONE mechanism: a per-session CODEX_HOME whose
 * `config.toml` carries the builtin-hundredfold stanza (capability in the 0600 file,
 * never on argv). Fresh AND resume point CODEX_HOME at the SAME per-session dir so
 * the codex thread rollout persists across turns.
 */
describe("prepareCodexSessionHome", () => {
  let realHome: string;
  let baseDir: string;

  beforeEach(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-home-test-"));
    realHome = path.join(root, "real-codex");
    baseDir = path.join(root, "session-homes");
    fs.mkdirSync(realHome, { recursive: true });
    // A real codex home with an auth.json and a base config.toml the operator set.
    fs.writeFileSync(path.join(realHome, "auth.json"), JSON.stringify({ token: "login" }));
    fs.writeFileSync(path.join(realHome, "config.toml"), 'model = "gpt-5.5"\napproval_policy = "never"\n');
    process.env.CODEX_HOME = realHome;
  });

  afterEach(() => {
    delete process.env.CODEX_HOME;
  });

  it("returns undefined when there is no hundredfold server with a capability", () => {
    expect(prepareCodexSessionHome(undefined, "sess-1", { baseDir })).toBeUndefined();
    const noCap: ResolvedMcpConfig = { mcpServers: { hundredfold: { command: "node", args: ["/e.js"] } } };
    expect(prepareCodexSessionHome(noCap, "sess-1", { baseDir })).toBeUndefined();
  });

  it("creates a 0700 per-session home with a 0600 config.toml carrying the hundredfold stanza + merged base", () => {
    const home = prepareCodexSessionHome(hundredfoldResolvedWithCapability(), "sess-1", { baseDir });
    expect(home).toBeDefined();
    expect(fs.existsSync(home!.home)).toBe(true);
    // Deterministic path — same session id → same dir every turn.
    expect(home!.home).toBe(path.join(baseDir, "sess-1"));

    expectPosixMode(home!.home, 0o700);

    const cfgPath = path.join(home!.home, "config.toml");
    expect(fs.existsSync(cfgPath)).toBe(true);
    expectPosixMode(fs.statSync(cfgPath), 0o600);

    const cfg = fs.readFileSync(cfgPath, "utf8");
    // Operator base settings preserved…
    expect(cfg).toContain('model = "gpt-5.5"');
    expect(cfg).toContain('approval_policy = "never"');
    // …plus the builtin hundredfold MCP stanza with the capability in the FILE.
    expect(cfg).toContain("[mcp_servers.hundredfold]");
    expect(cfg).toContain(CAPABILITY);
  });

  it("symlinks auth.json back to the real codex home (so token refreshes propagate)", () => {
    const home = prepareCodexSessionHome(hundredfoldResolvedWithCapability(), "sess-1", { baseDir })!;
    const authLink = path.join(home.home, "auth.json");
    expect(fs.existsSync(authLink)).toBe(true);
    expect(fs.lstatSync(authLink).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(authLink)).toBe(fs.realpathSync(path.join(realHome, "auth.json")));
  });

  it("shares immutable/cache-heavy Codex assets instead of duplicating them per session", () => {
    const sharedNames = ["plugins", "cache", "skills", "vendor_imports", ".tmp"];
    for (const name of sharedNames) {
      const shared = path.join(realHome, name);
      fs.mkdirSync(shared, { recursive: true });
      fs.writeFileSync(path.join(shared, "shared-marker"), name);
    }

    // Simulate a legacy overlay that already copied a full plugin checkout.
    const legacyPlugins = path.join(baseDir, "sess-1", "plugins");
    fs.mkdirSync(legacyPlugins, { recursive: true });
    fs.writeFileSync(path.join(legacyPlugins, "duplicated-marker"), "waste");

    const home = prepareCodexSessionHome(hundredfoldResolvedWithCapability(), "sess-1", { baseDir })!;

    for (const name of sharedNames) {
      const link = path.join(home.home, name);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.realpathSync(link)).toBe(fs.realpathSync(path.join(realHome, name)));
      expect(fs.readFileSync(path.join(link, "shared-marker"), "utf8")).toBe(name);
    }
    expect(fs.existsSync(path.join(home.home, "plugins", "duplicated-marker"))).toBe(false);
  });

  it("shares the models_cache.json file without ever mkdir-ing one in the real home", () => {
    // It is a ~350KB FILE, so it cannot ride SHARED_CODEX_HOME_DIRS: that path
    // mkdir's its target and would plant a bogus directory in the real codex home.
    const realCache = path.join(realHome, "models_cache.json");

    const withoutCache = prepareCodexSessionHome(hundredfoldResolvedWithCapability(), "sess-1", { baseDir })!;
    expect(fs.existsSync(realCache)).toBe(false);
    expect(fs.existsSync(path.join(withoutCache.home, "models_cache.json"))).toBe(false);

    fs.writeFileSync(realCache, '{"models":[]}');
    const first = prepareCodexSessionHome(hundredfoldResolvedWithCapability(), "sess-1", { baseDir })!;
    const second = prepareCodexSessionHome(hundredfoldResolvedWithCapability(), "sess-1", { baseDir })!;

    const link = path.join(second.home, "models_cache.json");
    expect(second.home).toBe(first.home);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(link)).toBe(fs.realpathSync(realCache));
    expect(fs.statSync(realCache).isFile()).toBe(true);
  });

  it("is idempotent across turns and rewrites config.toml when the capability rotates", () => {
    const first = prepareCodexSessionHome(hundredfoldResolvedWithCapability("cap-round-1"), "sess-1", { baseDir })!;
    const second = prepareCodexSessionHome(hundredfoldResolvedWithCapability("cap-round-2"), "sess-1", { baseDir })!;
    expect(second.home).toBe(first.home); // same stable dir across turns
    const cfg = fs.readFileSync(path.join(second.home, "config.toml"), "utf8");
    expect(cfg).toContain("cap-round-2");
    expect(cfg).not.toContain("cap-round-1"); // rewritten, not appended
  });

  it("strips any existing hundredfold MCP stanza from the base config before appending the fresh one", () => {
    fs.writeFileSync(
      path.join(realHome, "config.toml"),
      [
        'model = "gpt-5.5"',
        "[mcp_servers.search]",
        'command = "search"',
        "[mcp_servers.hundredfold]",
        'command = "old-node"',
        'args = ["old-entry.js"]',
        "[mcp_servers.hundredfold.env]",
        'HUNDREDFOLD_SESSION_ID = "old-session"',
        'HUNDREDFOLD_SESSION_CAPABILITY = "old-capability"',
        "[mcp_servers.filesystem]",
        'command = "filesystem"',
        "",
      ].join("\n"),
    );

    const first = prepareCodexSessionHome(hundredfoldResolvedWithCapability("cap-round-1"), "sess-1", { baseDir })!;
    const firstCfg = fs.readFileSync(path.join(first.home, "config.toml"), "utf8");

    expect(countTomlTable(firstCfg, "mcp_servers.hundredfold")).toBe(1);
    expect(countTomlTable(firstCfg, "mcp_servers.hundredfold.env")).toBe(1);
    expect(firstCfg).not.toContain("old-node");
    expect(firstCfg).not.toContain("old-capability");
    expect(firstCfg).toContain("[mcp_servers.search]");
    expect(firstCfg).toContain("[mcp_servers.filesystem]");
    expect(firstCfg).toContain("cap-round-1");

    fs.writeFileSync(path.join(realHome, "config.toml"), firstCfg);
    const second = prepareCodexSessionHome(hundredfoldResolvedWithCapability("cap-round-2"), "sess-1", { baseDir })!;
    const secondCfg = fs.readFileSync(path.join(second.home, "config.toml"), "utf8");

    expect(countTomlTable(secondCfg, "mcp_servers.hundredfold")).toBe(1);
    expect(countTomlTable(secondCfg, "mcp_servers.hundredfold.env")).toBe(1);
    expect(secondCfg).not.toContain("cap-round-1");
    expect(secondCfg).toContain("cap-round-2");
  });

  it("ignores CODEX_HOME when it points inside the per-session codex-homes base dir", () => {
    process.env.CODEX_HOME = path.join(baseDir, "poisoned-session-home");

    expect(realCodexHome(baseDir)).toBe(path.join(os.homedir(), ".codex"));
  });

  it("honors an external CODEX_HOME outside the per-session codex-homes base dir", () => {
    process.env.CODEX_HOME = realHome;

    expect(realCodexHome(baseDir)).toBe(realHome);
  });

  it("cleanup() removes the per-session dir; removeCodexSessionHome is a no-op when absent", () => {
    const home = prepareCodexSessionHome(hundredfoldResolvedWithCapability(), "sess-1", { baseDir })!;
    expect(fs.existsSync(home.home)).toBe(true);
    home.cleanup();
    expect(fs.existsSync(home.home)).toBe(false);
    // Idempotent removal by id — safe on non-codex / already-removed sessions.
    expect(() => removeCodexSessionHome("sess-1", baseDir)).not.toThrow();
    expect(() => removeCodexSessionHome("never-existed", baseDir)).not.toThrow();
  });
});

function countTomlTable(config: string, table: string): number {
  const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (config.match(new RegExp(`^\\s*\\[${escaped}\\]\\s*$`, "gm")) ?? []).length;
}

describe("buildCodexFreshArgs / buildCodexResumeArgs — no --profile, no capability on argv", () => {
  it("fresh argv has no --profile and never leaks the capability", () => {
    const opts = baseOpts({ model: "gpt-5.5", resolvedMcp: hundredfoldResolvedWithCapability() });
    const args = buildCodexFreshArgs(opts, "the prompt", /* homeActive */ true);
    expect(args).not.toContain("--profile");
    expect(args.join(" ")).not.toContain(CAPABILITY);
    // hundredfold server rides config.toml (home active) → NOT re-emitted on argv…
    expect(args.join(" ")).not.toContain("mcp_servers.hundredfold.command");
  });

  it("resume argv has no --profile, no -C, carries the resume id, and never leaks the capability", () => {
    const opts = baseOpts({
      model: "gpt-5.5",
      resumeSessionId: "thread-abc",
      resolvedMcp: hundredfoldResolvedWithCapability(),
    });
    const args = buildCodexResumeArgs(opts, "the prompt", /* homeActive */ true);
    expect(args.slice(0, 2)).toEqual(["exec", "resume"]);
    expect(args).not.toContain("--profile");
    expect(args).not.toContain("-C"); // codex exec resume rejects -C
    expect(args).toContain("thread-abc");
    expect(args.join(" ")).not.toContain(CAPABILITY);
    expect(args.join(" ")).not.toContain("mcp_servers.hundredfold.command");
  });

  it("still emits third-party stdio servers on argv even when the hundredfold home is active", () => {
    const resolved: ResolvedMcpConfig = {
      mcpServers: {
        ...hundredfoldResolvedWithCapability().mcpServers,
        search: { command: "npx", args: ["-y", "brave-search-mcp"] },
      },
    };
    const args = buildCodexFreshArgs(baseOpts({ resolvedMcp: resolved }), "p", true);
    expect(args.join(" ")).toContain('mcp_servers.search.command="npx"');
    expect(args.join(" ")).not.toContain("mcp_servers.hundredfold.command");
  });
});

/**
 * A prompt is user text, and codex's clap parser reads a leading `-` as a flag:
 * `codex exec "- "` exits 2 with `unexpected argument '- ' found` before the model
 * is ever reached. Both builders must fence their positionals behind `--`.
 */
describe("buildCodexFreshArgs / buildCodexResumeArgs — dash-leading prompts", () => {
  const dashPrompts = ["- ", "-p do the thing", "--json output please", "-"];

  it.each(dashPrompts)("fresh argv passes %j as a positional, not a flag", (prompt) => {
    const args = buildCodexFreshArgs(baseOpts(), prompt, true);
    const separator = args.indexOf("--");
    expect(separator).toBeGreaterThanOrEqual(0);
    expect(args.slice(separator + 1)).toEqual([prompt]);
  });

  it.each(dashPrompts)("resume argv passes %j as a positional, not a flag", (prompt) => {
    const args = buildCodexResumeArgs(baseOpts({ resumeSessionId: "thread-abc" }), prompt, true);
    const separator = args.indexOf("--");
    expect(separator).toBeGreaterThanOrEqual(0);
    // Both positionals sit after the separator, session id first.
    expect(args.slice(separator + 1)).toEqual(["thread-abc", prompt]);
  });
});

describe("codexChildEnv — CODEX_HOME wiring", () => {
  it("points CODEX_HOME at the per-session home and strips inherited CODEX_*", () => {
    const base = { PATH: "/usr/bin", CODEX_HOME: "/real/.codex", CODEX_API_KEY: "x", CLAUDECODE: "1" };
    const env = codexChildEnv(base, "sess-1", "/hundredfold/tmp/codex-homes/sess-1");
    expect(env.CODEX_HOME).toBe("/hundredfold/tmp/codex-homes/sess-1");
    expect(env.CODEX_API_KEY).toBeUndefined(); // inherited CODEX_* stripped
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.HUNDREDFOLD_SESSION_ID).toBe("sess-1");
    expect(env.PATH).toBe("/usr/bin");
  });

  it("strips inherited lifecycle takeover state from engine children", () => {
    const env = codexChildEnv({
      PATH: "/usr/bin",
      HUNDREDFOLD_TAKE_PORT: "1",
      HUNDREDFOLD_HOME_IDENTITY: "/private/tmp/hundredfold-home",
    }, "sess-1");

    expect(env.HUNDREDFOLD_TAKE_PORT).toBeUndefined();
    expect(env.HUNDREDFOLD_HOME_IDENTITY).toBeUndefined();
  });

  it("omits CODEX_HOME when no per-session home is active (default ~/.codex path)", () => {
    const env = codexChildEnv({ PATH: "/usr/bin" }, "sess-1");
    expect(env.CODEX_HOME).toBeUndefined();
    expect(env.HUNDREDFOLD_SESSION_ID).toBe("sess-1");
  });
});

describe("a server of the operator's own with env", () => {
  const KEY = "sk-user-server-key-456";
  const ownServer: ResolvedMcpConfig = {
    mcpServers: { search: { command: "npx", args: ["-y", "brave-search-mcp"], env: { BRAVE_API_KEY: KEY, PAGE_SIZE: 20 as unknown as string } } },
  };
  let realHome: string;
  let baseDir: string;

  beforeEach(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-own-server-"));
    realHome = path.join(root, "real-codex");
    baseDir = path.join(root, "session-homes");
    fs.mkdirSync(realHome, { recursive: true });
    fs.writeFileSync(path.join(realHome, "config.toml"), 'model = "gpt-5.5"\n\n[mcp_servers.search]\ncommand = "old"\n\n[mcp_servers."search".env]\nOLD = "1"\n\n[mcp_servers.mine]\ncommand = "kept"\n');
    process.env.CODEX_HOME = realHome;
  });

  afterEach(() => {
    delete process.env.CODEX_HOME;
  });

  const configOf = (home: { home: string }) => fs.readFileSync(path.join(home.home, "config.toml"), "utf8");

  it("reaches Codex with its env, from a 0600 file and never from argv", () => {
    const home = prepareCodexSessionHome(ownServer, "sess-1", { baseDir })!;
    expectPosixMode(fs.statSync(path.join(home.home, "config.toml")), 0o600);
    const config = configOf(home);
    expect(config).toContain('[mcp_servers.search]\ncommand = "npx"\nargs = ["-y", "brave-search-mcp"]\n[mcp_servers.search.env]\n');
    expect(config).toContain(`BRAVE_API_KEY = "${KEY}"\nPAGE_SIZE = "20"`);
    // Its own table replaces the operator's of the same name: TOML takes a table once. Theirs under other names stay.
    expect(config.match(/^\[mcp_servers\.search\]$/gm)).toHaveLength(1);
    expect(config).not.toContain("OLD");
    expect(config).toContain('[mcp_servers.mine]\ncommand = "kept"');

    for (const args of [buildCodexFreshArgs(baseOpts({ resolvedMcp: ownServer }), "hi", true), buildCodexResumeArgs(baseOpts({ resolvedMcp: ownServer, resumeSessionId: "t" }), "hi", true)]) {
      expect(args.join(" ")).not.toContain("mcp_servers.search");
      expect(args.join(" ")).not.toContain(KEY);
    }
    expect(codexMcpConfigArgs(ownServer).join(" ")).not.toContain(KEY);
  });

  it("sits beside the built-in server and its capability", () => {
    const both = { mcpServers: { ...hundredfoldResolvedWithCapability().mcpServers, ...ownServer.mcpServers } };
    const config = configOf(prepareCodexSessionHome(both, "sess-1", { baseDir })!);
    expect(config).toContain(CAPABILITY);
    expect(config).toContain(KEY);
    expect(codexMcpConfigArgs(both, { homeActive: true })).toEqual([]);
  });

  const rollout = (home: string, thread: string) => path.join(home, "sessions", "2026", "01", "01", `rollout-x-${thread}.jsonl`);
  const file = (at: string) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, "{}\n"); };

  it("brings a thread filed in the real home along, so the resume still finds it", () => {
    file(rollout(realHome, "thread-9"));
    const home = prepareCodexSessionHome(ownServer, "sess-1", { baseDir, resumeThreadId: "thread-9" })!;
    expect(fs.existsSync(rollout(home.home, "thread-9"))).toBe(true);
  });

  it("stays on the overlay that holds the thread once no server needs it, dropping the key", () => {
    const home = prepareCodexSessionHome(ownServer, "sess-1", { baseDir })!;
    file(rollout(home.home, "thread-9"));
    const later = prepareCodexSessionHome({ mcpServers: {} }, "sess-1", { baseDir, resumeThreadId: "thread-9" })!;
    expect(later.home).toBe(home.home);
    expect(configOf(later)).not.toContain(KEY);
  });
});
