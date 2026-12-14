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

/**
 * Arm a gate whose first probe times out and whose retry answers only when
 * `passProbe` is called, send a turn into the wait, and record what reaches the
 * engine. The retry is held by hand, so no case depends on how fast it runs.
 */
async function sendIntoTheWait(suffix: string) {
  let probes = 0;
  let answer: (res: Response) => void = () => {};
  const held = new Promise<Response>((resolve) => { answer = resolve; });
  await attachment.armHundredfoldAttachGate(undefined, {
    gatewayUrl: "http://127.0.0.1:1",
    home,
    retryDelayMs: () => 1,
    fetchFn: (async () => {
      if (++probes === 1) throw new Error("This operation was aborted");
      return held;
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
  const passProbe = async (): Promise<void> => {
    answer({ status: 200 } as Response);
    await eventually(() => expect(attachment.getHundredfoldAttachGate()?.ok).toBe(true));
  };
  return { context, session, prompts, passProbe };
}

/** Long enough for every turn the verdict released to reach the engine. */
const released = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("a turn waiting for the MCP health probe", () => {
  it("does not run once stopped", async () => {
    const { context, session, prompts, passProbe } = await sendIntoTheWait("stop-only");
    await request(context, "POST", `/api/sessions/${session.id}/stop`);
    await passProbe();
    await released();
    expect(prompts).toEqual([]);
  });

  it("does not run once stopped, even when a new message has set the session running again", async () => {
    const { context, session, prompts, passProbe } = await sendIntoTheWait("stop-send");
    await request(context, "POST", `/api/sessions/${session.id}/stop`);
    await send(context, session.id, "no, do this instead");
    await passProbe();
    await eventually(() => expect(prompts).toContain("no, do this instead"), 20_000);
    await released();
    expect(prompts).toEqual(["no, do this instead"]);
  }, 30_000);

  it("keeps the session's heartbeat fresh, so the status reconciler leaves it alone", async () => {
    const { session, prompts, passProbe } = await sendIntoTheWait("heartbeat");
    const before = registry.getSession(session.id)!.lastActivity;
    await eventually(() => expect(registry.getSession(session.id)!.lastActivity > before).toBe(true), 20_000);
    expect(prompts).toEqual([]);
    await passProbe();
    await eventually(() => expect(prompts).toEqual(["delete the old thing"]), 20_000);
  }, 60_000);
});
