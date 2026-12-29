import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineRunOpts } from "../../shared/types.js";
import { localOpencodeLaunch } from "../opencode-launch.js";
import { cleanupOpencodeSessionConfig } from "../opencode-mcp.js";

/**
 * The plugin that holds an OpenCode 2 `run` turn until its MCP servers' tools
 * are registered (assets/opencode/mcp-wait), and where it is staged. Against the
 * real binary it is covered in opencode-v2-e2e.test.ts.
 */

const PLUGIN = new URL("../../../assets/opencode/mcp-wait/v2/index.js", import.meta.url).href;
const { default: plugin } = await import(PLUGIN) as { default: { setup: (ctx: unknown) => Promise<void> } };

describe("where a run turn stages the MCP wait", () => {
  const resolvedMcp = { mcpServers: { hundredfold: { command: "node", args: ["server.js"] } } };

  function stagedPlugins(api: 1 | 2, opts: Partial<EngineRunOpts>): unknown[] {
    const plan = localOpencodeLaunch({ prompt: "hi", cwd: process.cwd(), ...opts }, "mcp-wait-launch", { disableFff: true, api });
    if (!plan.configHandle?.staged) return [];
    const config = JSON.parse(fs.readFileSync(plan.configHandle.configPath, "utf8")) as { plugin?: unknown[]; plugins?: unknown[] };
    cleanupOpencodeSessionConfig(plan.configHandle);
    return config.plugins ?? config.plugin ?? [];
  }
  const waits = (plugins: unknown[]) => plugins.filter((entry) => JSON.stringify(entry).includes("mcp-wait"));

  it("names the staged servers to a plugin that exists", () => {
    const [entry, ...rest] = waits(stagedPlugins(2, { resolvedMcp })) as { package: string; options: unknown }[];
    expect(rest).toEqual([]);
    expect(entry!.options).toEqual({ servers: ["hundredfold"] });
    expect(fs.existsSync(`${entry!.package.slice("file:".length)}/package.json`)).toBe(true);
  });

  it("is left out on 1.x, which waits by itself, and with no MCP server", () => {
    expect(waits(stagedPlugins(1, { resolvedMcp }))).toEqual([]);
    expect(waits(stagedPlugins(2, {}))).toEqual([]);
  });
});

describe("the MCP wait plugin", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Run the plugin's setup against servers whose status and tools follow the clock; answers when setup returned. */
  async function heldFor(world: (ms: number) => { status?: string; tool?: boolean }, servers: unknown = ["hundredfold"]): Promise<number | undefined> {
    const started = Date.now();
    const now = () => world(Date.now() - started);
    let returned: number | undefined;
    void plugin.setup({
      options: { servers },
      mcp: { list: async () => ({ data: now().status ? [{ name: "hundredfold", status: { status: now().status } }] : [] }) },
      tool: { list: async () => (now().tool ? [{ id: "hundredfold_echo", options: { namespace: "hundredfold" } }] : []) },
    }).then(() => { returned = Date.now() - started; });
    await vi.advanceTimersByTimeAsync(40_000);
    return returned;
  }

  it("holds until the connected server's tools are registered, not only until it connects", async () => {
    const held = await heldFor((ms) => ({ status: ms < 2000 ? "pending" : "connected", tool: ms >= 2100 }));
    expect(held).toBeGreaterThanOrEqual(2100);
    expect(held).toBeLessThan(2200);
  });

  it("lets a failed server go at once, and one with no tools after a moment", async () => {
    expect(await heldFor(() => ({ status: "failed" }))).toBeLessThan(100);
    const toolless = await heldFor(() => ({ status: "connected" }));
    expect(toolless).toBeGreaterThanOrEqual(1000);
    expect(toolless).toBeLessThan(1100);
  });

  it("gives up on a server opencode never lists, or that stays pending", async () => {
    expect(await heldFor(() => ({}))).toBeLessThan(6100);
    const pending = await heldFor(() => ({ status: "pending" }));
    expect(pending).toBeGreaterThanOrEqual(30_000);
    expect(pending).toBeLessThan(30_100);
  });

  it("does nothing without servers to wait for, and never fails the turn", async () => {
    expect(await heldFor(() => ({ status: "pending" }), [])).toBe(0);
    await expect(plugin.setup({ options: { servers: ["hundredfold"] }, mcp: { list: async () => { throw new Error("no such API"); } } })).resolves.toBeUndefined();
  });
});
