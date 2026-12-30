import { afterEach, describe, expect, it, vi } from "vitest";

// node-pty loads a native module at import time; nothing here spawns.
vi.mock("node-pty", () => ({ spawn: vi.fn() }));
const order: string[] = [];
vi.mock("../../work-grants/end-session.js", () => ({
  endSessionAllowance: (_session: unknown, after: Promise<void> | null = null) => {
    order.push("scopes taken");
    if (after) void after.then(() => order.push("scopes ended"));
    else order.push("scopes ended at once");
  },
}));

import { useContextMeterHarness } from "./session-context-api-harness.js";

const h = useContextMeterHarness();

/** A stop ends the session's scope: after the turn it cut short where a server outlives the turn, else straight away. */
describe("the order of a stop and the end of the session's scope", () => {
  afterEach(() => { vi.restoreAllMocks(); order.length = 0; });

  function runningOn(engine: Record<string, unknown>): string {
    const full = { run: vi.fn(), isAlive: () => true, killAll: vi.fn(), killIdle: vi.fn(), kill: () => order.push("turn interrupted"), ...engine };
    vi.spyOn(h.apiCtx.sessionManager, "getEngine").mockReturnValue(full as never);
    vi.spyOn(h.apiCtx.sessionManager, "getEngines").mockReturnValue(new Map([[String(engine.name), full as never]]));
    const session = h.newSession(String(engine.name));
    h.registry.updateSession(session.id, { status: "running" });
    return session.id;
  }

  it("waits for a server that outlives its turn", async () => {
    let settle!: () => void;
    const id = runningOn({ name: "opencode", retireServer: () => { order.push("server retired"); return new Promise<void>((resolve) => { settle = resolve; }); } });
    expect((await h.request("POST", `/api/sessions/${id}/stop`)).status).toBe(200);
    expect(order).toEqual(["turn interrupted", "server retired", "scopes taken"]);
    settle();
    await vi.waitFor(() => expect(order.at(-1)).toBe("scopes ended"));
  });

  it.each([["an engine with a process per turn", { name: "claude" }], ["a server in no scope", { name: "opencode", retireServer: () => null }]])("does not wait for %s", async (_what, engine) => {
    const id = runningOn(engine);
    await h.request("POST", `/api/sessions/${id}/stop`);
    expect(order).toEqual(["turn interrupted", "scopes taken", "scopes ended at once"]);
  });
});
