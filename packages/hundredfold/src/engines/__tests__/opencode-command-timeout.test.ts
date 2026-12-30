import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  COMMAND_TIMEOUT_ENV,
  commandTimeoutPluginEntry,
  DEFAULT_COMMAND_TIMEOUT_MS,
  localAssetsDir,
  localCommandTimeoutPlugins,
  remoteAssetsDir,
  resolveCommandTimeoutMs,
} from "../opencode-command-timeout.js";
import { buildOpencodeSessionConfigFor } from "../opencode-mcp.js";
import { opencodeProcessEnv } from "../opencode-launch.js";

/**
 * The command ceiling: its config, where its plugin is listed, and what the
 * two plugins (assets/opencode/command-timeout) do to a shell call. They are
 * loaded here as opencode loads them; the real-binary check is in
 * opencode-v2-e2e.test.ts.
 */

const v1Module = () => import(pathToFileURL(path.join(localAssetsDir(), "opencode", "command-timeout", "v1.js")).href);
const v2Module = () => import(pathToFileURL(path.join(localAssetsDir(), "opencode", "command-timeout", "v2", "index.js")).href);

afterEach(() => vi.unstubAllEnvs());

describe("engines.opencode.commandTimeoutMs", () => {
  it("defaults to 30 minutes and turns off at 0 or anything that is not a positive number", () => {
    expect(DEFAULT_COMMAND_TIMEOUT_MS).toBe(1_800_000);
    expect(resolveCommandTimeoutMs(undefined)).toBe(DEFAULT_COMMAND_TIMEOUT_MS);
    expect(resolveCommandTimeoutMs({})).toBe(DEFAULT_COMMAND_TIMEOUT_MS);
    expect(resolveCommandTimeoutMs({ commandTimeoutMs: 600_000 })).toBe(600_000);
    expect(resolveCommandTimeoutMs({ commandTimeoutMs: 0 })).toBe(0);
    expect(resolveCommandTimeoutMs({ commandTimeoutMs: -1 })).toBe(0);
    expect(resolveCommandTimeoutMs({ commandTimeoutMs: "10m" })).toBe(0);
  });

  it("is passed to opencode in the environment, only when set", () => {
    expect(opencodeProcessEnv({ disableFff: true, commandTimeoutMs: 5000 })[COMMAND_TIMEOUT_ENV]).toBe("5000");
    expect(opencodeProcessEnv({ disableFff: true })).not.toHaveProperty(COMMAND_TIMEOUT_ENV);
    expect(opencodeProcessEnv({ disableFff: true, commandTimeoutMs: 0 })).not.toHaveProperty(COMMAND_TIMEOUT_ENV);
  });
});

describe("where the plugin is listed", () => {
  it("names a module URL for 1.x and a package directory for 2.x", () => {
    expect(commandTimeoutPluginEntry(1, "/opt/hundredfold/assets", path.posix.join)).toBe("file:///opt/hundredfold/assets/opencode/command-timeout/v1.js");
    expect(commandTimeoutPluginEntry(2, "/opt/hundredfold/assets", path.posix.join)).toBe("file:/opt/hundredfold/assets/opencode/command-timeout/v2");
  });

  it("finds a remote host's assets from its hundredfold install's MCP entry directory", () => {
    expect(remoteAssetsDir("/usr/lib/node_modules/hundredfold/dist/src/mcp")).toBe("/usr/lib/node_modules/hundredfold/assets");
  });

  it("lists this install's plugin only when the ceiling is on", () => {
    expect(localCommandTimeoutPlugins(2, 0)).toEqual([]);
    const [entry] = localCommandTimeoutPlugins(2, 1000);
    expect(entry).toMatch(/^file:\/.*\/assets\/opencode\/command-timeout\/v2$/);
  });

  it("adds it to the staged config beside the MCP servers, in each API's own key", () => {
    const mcp = { mcpServers: { hundredfold: { command: "node", args: ["server.js"] } } };
    expect(buildOpencodeSessionConfigFor(mcp, 1, ["file:///p/v1.js"])).toMatchObject({ plugin: ["file:///p/v1.js"], mcp: { hundredfold: { type: "local" } } });
    const v2 = buildOpencodeSessionConfigFor(mcp, 2, ["file:/p/v2"]);
    expect(v2).toMatchObject({ plugins: ["file:/p/v2"], mcp: { servers: { hundredfold: { codemode: false } } } });
    expect(v2).not.toHaveProperty("plugin");
  });

  it("stages a config for it even when the session has no MCP servers, and none without either", () => {
    expect(buildOpencodeSessionConfigFor(undefined, 1, ["file:///p/v1.js"])).toEqual({ $schema: "https://opencode.ai/config.json", mcp: {}, plugin: ["file:///p/v1.js"] });
    expect(buildOpencodeSessionConfigFor(undefined, 2, ["file:/p/v2"])).toEqual({ $schema: "https://opencode.ai/config.json", mcp: { servers: {} }, plugins: ["file:/p/v2"] });
    expect(buildOpencodeSessionConfigFor(undefined, 2, [])).toBeUndefined();
  });
});

describe("the 1.x plugin", () => {
  it("caps the bash tool's timeout, gives one to a call that asked for none, and leaves a smaller one", async () => {
    vi.stubEnv(COMMAND_TIMEOUT_ENV, "3000");
    const exports = await v1Module();
    expect(Object.keys(exports)).toHaveLength(1);
    const hooks = await (Object.values(exports)[0] as () => Promise<Record<string, (i: unknown, o: { args: Record<string, unknown> }) => Promise<void>>>)();
    const before = hooks["tool.execute.before"]!;
    const call = async (tool: string, args: Record<string, unknown>) => {
      const output = { args: { ...args } };
      await before({ tool, sessionID: "ses_test", callID: "call_test" }, output);
      return output.args.timeout;
    };
    expect(await call("bash", { command: "x", timeout: 600_000 })).toBe(3000);
    expect(await call("bash", { command: "x" })).toBe(3000);
    expect(await call("bash", { command: "x", timeout: 0 })).toBe(3000);
    expect(await call("bash", { command: "x", timeout: 1000 })).toBe(1000);
    expect(await call("read", { filePath: "x", timeout: 600_000 })).toBe(600_000);
  });

  it("does nothing without the ceiling", async () => {
    vi.stubEnv(COMMAND_TIMEOUT_ENV, "");
    const exports = await v1Module();
    expect(await (Object.values(exports)[0] as () => Promise<unknown>)()).toEqual({});
  });
});

describe("the 2.x plugin", () => {
  async function hookWith(ceiling: string) {
    vi.stubEnv(COMMAND_TIMEOUT_ENV, ceiling);
    const plugin = (await v2Module()).default as { id: string; setup: (ctx: unknown) => Promise<void> };
    let hook: ((event: { tool: string; input: Record<string, unknown> }) => Promise<void>) | undefined;
    await plugin.setup({ tool: { hook: async (name: string, fn: typeof hook) => { if (name === "execute.before") hook = fn; } } });
    return { plugin, hook };
  }

  it("caps a foreground shell command's timeout, 0 and none included, and leaves background ones alone", async () => {
    const { plugin, hook } = await hookWith("3000");
    expect(plugin.id).toBe("hundredfold-command-timeout");
    const call = async (tool: string, input: Record<string, unknown>) => {
      const event = { tool, input: { ...input } };
      await hook!(event);
      return event.input.timeout;
    };
    expect(await call("shell", { command: "x", timeout: 0 })).toBe(3000);
    expect(await call("shell", { command: "x" })).toBe(3000);
    expect(await call("shell", { command: "x", timeout: 600_000 })).toBe(3000);
    expect(await call("shell", { command: "x", timeout: 1000 })).toBe(1000);
    expect(await call("shell", { command: "x", background: true })).toBeUndefined();
    expect(await call("read", { path: "x", timeout: 0 })).toBe(0);
  });

  it("registers nothing without the ceiling", async () => {
    const { hook } = await hookWith("0");
    expect(hook).toBeUndefined();
  });
});

/** OpenCode 2.6 moves a command that ran out of time to the background instead of stopping it. */
describe.skipIf(process.platform === "win32")("the 2.x plugin, on a command 2.6 moved to the background", () => {
  type After = (event: { tool: string; input: Record<string, unknown>; result: Record<string, unknown> }) => Promise<void>;

  async function afterHook(): Promise<After> {
    vi.stubEnv(COMMAND_TIMEOUT_ENV, "3000");
    const plugin = (await v2Module()).default as { setup: (ctx: unknown) => Promise<void> };
    let hook: After | undefined;
    await plugin.setup({ tool: { hook: async (name: string, fn: After) => { if (name === "execute.after") hook = fn; } } });
    return hook!;
  }

  const outOfTime = "The command did not finish within its timeout of 3 seconds and was moved to the background.";
  const movedResult = (pid: number, ...why: string[]) => ({
    output: { output: "moved", status: "running" },
    content: ["Command moved to the background (shell ID: sh_test).", `PID: ${pid}`, "Output is streaming to: /tmp/sh_test.out", ...why]
      .map((line) => ({ type: "text", text: line })),
    metadata: { status: "running", shellID: "sh_test", pid },
  });

  /** A command in a process group of its own, as opencode starts one. */
  function command(script: string): { pid: number; ended: Promise<NodeJS.Signals | null> } {
    const child = spawn("sh", ["-c", script], { detached: true, stdio: "ignore" });
    return { pid: child.pid!, ended: new Promise((resolve) => child.on("exit", (_code, signal) => resolve(signal))) };
  }
  const running = (pid: number) => { try { process.kill(-pid, 0); return true; } catch { return false; } };

  it("stops it and tells the model, with the time it had", async () => {
    const after = await afterHook();
    const { pid, ended } = command("sleep 30; true");
    const event = { tool: "shell", input: { command: "sleep 30" }, result: movedResult(pid, outOfTime) };
    await after(event);
    expect(await ended).toBe("SIGTERM");
    expect(running(pid)).toBe(false);
    expect(event.result.content).toEqual([{ type: "text", text:
      "Command exceeded timeout of 3000 ms and was stopped. Retry with a larger timeout if the command is expected to take longer. Its output is in /tmp/sh_test.out" }]);
    expect(event.result.output).toMatchObject({ output: expect.stringContaining("was stopped") });
  });

  it("kills one that ignores the request to stop", async () => {
    const after = await afterHook();
    const { pid, ended } = command("trap '' TERM; sleep 30; true");
    await new Promise((r) => setTimeout(r, 300));
    await after({ tool: "shell", input: {}, result: movedResult(pid, outOfTime) });
    expect(await ended).toBe("SIGKILL");
    expect(running(pid)).toBe(false);
  }, 15_000);

  it.each([["", true], ["4", false]])("leaves a granted command to its grant, unless the gateway caps its wait (%j)", async (cap, left) => {
    vi.stubEnv("HUNDREDFOLD_OPENCODE_GRANT_MODULE", pathToFileURL(path.resolve(localAssetsDir(), "..", "src", "work-grants", "opencode-grant.ts")).href);
    vi.stubEnv("HUNDREDFOLD_GRANTS_GATEWAY", "0a1b2c3d");
    vi.stubEnv("HUNDREDFOLD_GRANT_MAX_WAIT_MINUTES", cap);
    const after = await afterHook();
    const { pid, ended } = command("sleep 30; true");
    try {
      await after({ tool: "shell", input: { command: "hundredfold grant run -- pnpm test" }, result: movedResult(pid, outOfTime) });
      expect(running(pid)).toBe(left);
    } finally {
      if (running(pid)) process.kill(-pid, "SIGKILL");
      await ended;
    }
  }, 15_000);

  it("leaves a background command, and one moved by hand, running", async () => {
    const after = await afterHook();
    const { pid, ended } = command("sleep 30; true");
    try {
      const asked = { tool: "shell", input: { background: true }, result: movedResult(pid, outOfTime) };
      const byHand = { tool: "shell", input: {}, result: movedResult(pid) };
      const before = structuredClone(byHand.result);
      await after(asked);
      await after(byHand);
      expect(running(pid)).toBe(true);
      expect(byHand.result).toEqual(before);
    } finally {
      process.kill(-pid, "SIGKILL");
      await ended;
    }
  });
});
