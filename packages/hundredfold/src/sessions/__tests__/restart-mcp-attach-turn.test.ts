import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  EMPLOYEE,
  connectorMessage,
  connectorStub,
  createTestHome,
  engineResult,
  eventually,
  testConfig,
} from "./helpers/turn-parity-harness.js";

/**
 * A gateway restart replays interrupted turns while the gateway is still busy
 * booting, and the first MCP health probe can time out in that window. A turn
 * resolved then used to launch without the company toolset, and its warm engine
 * process kept it that way. The turn waits for the probe's retry instead.
 */

createTestHome("hundredfold-restart-mcp-");
const dbModule = await import("../../shared/db.js");
const attachment = await import("../../mcp/attachment.js");
const { findBuiltinMcp } = await import("../../mcp/builtin-name.js");

vi.mock("../callbacks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../callbacks.js")>()),
  notifyParentSession: () => {},
  notifyParentSessionAndWait: async () => {},
}));

let ManagerClass: typeof import("../manager.js").SessionManager;
let registry: typeof import("../registry.js");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-restart-mcp-gateway-"));

beforeAll(async () => {
  [registry, { SessionManager: ManagerClass }] = await Promise.all([
    import("../registry.js"),
    import("../manager.js"),
  ]);
  dbModule.initDb();
  fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ token: "a".repeat(40) }));
});

afterAll(() => {
  attachment.setHundredfoldAttachGate(null);
  fs.rmSync(home, { recursive: true, force: true });
});

/** Arm the gate with a first probe that times out and a retry that passes, then send one turn. */
async function turnBeforeTheProbePasses(key: string) {
  let probes = 0;
  const firstProbeFailsThenPasses = (async () => {
    if (++probes === 1) throw new Error("This operation was aborted");
    return { status: 200 } as Response;
  }) as unknown as typeof fetch;
  await attachment.armHundredfoldAttachGate(undefined, {
    gatewayUrl: "http://127.0.0.1:1",
    home,
    fetchFn: firstProbeFailsThenPasses,
    retryDelayMs: () => 300,
  });
  expect(attachment.getHundredfoldAttachGate()).toMatchObject({ ok: false });

  const launches: Array<{ resolvedMcp?: { mcpServers: Record<string, unknown> } }> = [];
  const claude = {
    name: "claude",
    run: async (opts: (typeof launches)[number]) => {
      launches.push(opts);
      return engineResult({ result: "done" });
    },
  };
  const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "restart-boot");
  const routed = manager.route(connectorMessage(key, "carry on"), connectorStub(), {
    employee: { name: EMPLOYEE, engine: "claude", persona: "Restart fixture" } as never,
  });
  const session = () => registry.listSessions().find((row) => row.sessionKey === key);
  return { launches, routed, session, probes: () => probes };
}

describe("a turn that starts before the MCP health probe has passed", () => {
  it("waits for the retry and runs with the company toolset", async () => {
    const turn = await turnBeforeTheProbePasses("stub:restart-mcp");
    await turn.routed;
    await eventually(() => turn.session()?.status === "idle");

    expect(turn.probes()).toBe(2);
    expect(findBuiltinMcp(turn.launches[0]?.resolvedMcp?.mcpServers)).toBeDefined();
  });

  it("does not run when it is stopped during the wait", async () => {
    const turn = await turnBeforeTheProbePasses("stub:restart-mcp-stopped");
    await eventually(() => turn.session()?.status === "running");
    registry.updateSession(turn.session()!.id, { status: "interrupted", attemptOutcome: "interrupted" });
    await turn.routed;
    await eventually(() => attachment.getHundredfoldAttachGate()?.ok === true);
    // The waiting turn is released by the same verdict; give it the chance to launch.
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(turn.launches).toEqual([]);
    expect(turn.session()?.status).toBe("interrupted");
  });
});
