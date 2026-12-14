import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createParent, eventually, makeContext, queueModule, registry, resetCallbackState } from "./helpers/callback-harness.js";
import { request, send } from "./helpers/queue-delivery-harness.js";
import * as attachment from "../../mcp/attachment.js";
import type { Engine, EngineRunOpts } from "../../shared/types.js";

/**
 * A turn waits for the MCP health probe before it launches. Whatever happens to
 * it during that wait has to hold once the probe passes: a stopped turn stays
 * unrun, through the real stop and message routes.
 */

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-restart-mcp-stop-"));
fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ token: "a".repeat(40) }));

beforeEach(resetCallbackState);
afterAll(() => {
  attachment.setHundredfoldAttachGate(null);
  fs.rmSync(home, { recursive: true, force: true });
});

/** Arm a gate whose first probe times out, send a turn into the wait, and record what reaches the engine. */
async function sendIntoTheWait(suffix: string, retryMs: number) {
  let probes = 0;
  await attachment.armHundredfoldAttachGate(undefined, {
    gatewayUrl: "http://127.0.0.1:1",
    home,
    retryDelayMs: () => retryMs,
    fetchFn: (async () => {
      if (++probes === 1) throw new Error("This operation was aborted");
      return { status: 200 } as Response;
    }) as unknown as typeof fetch,
  });
  const prompts: string[] = [];
  const engine = {
    name: "stub",
    run: async (opts: EngineRunOpts) => {
      prompts.push(opts.prompt);
      return { sessionId: "s", result: "ok" };
    },
    kill: () => {},
    isAlive: () => false,
    killAll: () => {},
  } as unknown as Engine;
  const context = makeContext(engine, new queueModule.SessionQueue(), []);
  const session = createParent(suffix);
  await send(context, session.id, "delete the old thing");
  await eventually(() => expect(registry.getSession(session.id)?.status).toBe("running"));
  return { context, session, prompts };
}

async function probePassed(): Promise<void> {
  await eventually(() => expect(attachment.getHundredfoldAttachGate()?.ok).toBe(true));
  // Long enough for every turn the verdict released to reach the engine.
  await new Promise((resolve) => setTimeout(resolve, 300));
}

describe("a turn waiting for the MCP health probe", () => {
  it("does not run once stopped", async () => {
    const { context, session, prompts } = await sendIntoTheWait("stop-only", 500);
    await request(context, "POST", `/api/sessions/${session.id}/stop`);
    await probePassed();
    expect(prompts).toEqual([]);
  });

  it("does not run once stopped, even when a new message has set the session running again", async () => {
    const { context, session, prompts } = await sendIntoTheWait("stop-send", 500);
    await request(context, "POST", `/api/sessions/${session.id}/stop`);
    await send(context, session.id, "no, do this instead");
    await probePassed();
    expect(prompts).toEqual(["no, do this instead"]);
  });

  it("keeps the session's heartbeat fresh, so the status reconciler leaves it alone", async () => {
    const { session, prompts } = await sendIntoTheWait("heartbeat", 6_000);
    const before = registry.getSession(session.id)!.lastActivity;
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    expect(prompts).toEqual([]);
    expect(registry.getSession(session.id)!.lastActivity > before).toBe(true);
    await probePassed();
    expect(prompts).toEqual(["delete the old thing"]);
  }, 30_000);
});
