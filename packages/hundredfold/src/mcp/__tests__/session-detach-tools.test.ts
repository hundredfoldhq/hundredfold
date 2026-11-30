import { describe, expect, it } from "vitest";
import { buildSessionTools } from "../session-tools.js";
import { buildDelegationTools } from "../delegation-tools.js";
import { handleMcpRequest } from "../server.js";
import type { HundredfoldMcpContext, HundredfoldMcpTool } from "../toolkit.js";

/** `stop_session` detach, and `notifyParent` on `spawn_session` and `delegate_task`, against a stubbed gateway. */

const sessionTool = (name: string): HundredfoldMcpTool => {
  const tool = buildSessionTools().find((t) => t.name === name);
  if (!tool) throw new Error(`no ${name}`);
  return tool;
};
const delegateTool = (): HundredfoldMcpTool => buildDelegationTools()[0]!;

function gateway(reply: { status: number; body: unknown }) {
  const calls: Array<{ method?: string; path: string; body: unknown }> = [];
  const ctx: HundredfoldMcpContext = {
    gatewayUrl: "http://gateway.test",
    callerSessionId: "parent",
    sessionCapability: "cap-test",
    fetchFn: (async (url: string | URL, init?: RequestInit) => {
      calls.push({ method: init?.method, path: new URL(String(url)).pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      return { status: reply.status, text: async () => JSON.stringify(reply.body) } as unknown as Response;
    }) as unknown as typeof fetch,
  };
  return { calls, ctx };
}

type Out = Record<string, unknown> & { hint: string };

describe("stop_session with detach", () => {
  it("leaves today's stop alone when detach is omitted", async () => {
    const { calls, ctx } = gateway({ status: 200, body: { wasRunning: true } });
    const out = (await sessionTool("stop_session").handler({ sessionId: "child" }, ctx)) as Out;
    expect(calls).toEqual([{ method: "POST", path: "/api/sessions/child/stop", body: {} }]);
    expect(out.action).toBe("stopped");
  });

  it("detach: true detaches the caller from the child through the caller's own session, and stops nothing", async () => {
    const { calls, ctx } = gateway({ status: 200, body: { detached: [{ childSessionId: "child", createdAt: "t", alreadyDetached: false }], withdrawnQueueItems: 0, heartbeat: "none" } });
    const out = (await sessionTool("stop_session").handler({ sessionId: "child", detach: true }, ctx)) as Out;
    expect(calls).toEqual([{ method: "POST", path: "/api/sessions/parent/detach", body: { childSessionId: "child" } }]);
    expect(out).toMatchObject({ action: "detached", detached: ["child"] });
    expect(out.hint).toMatch(/^It keeps running; nothing was stopped\. Its automatic updates no longer wake you, but a message it sends you on purpose still arrives/);
    expect(out.hint).toMatch(/detach: false re-attaches/);
  });

  it("detach: true on the caller's own id detaches every child, and says so when there were none", async () => {
    const some = gateway({ status: 200, body: { detached: [{ childSessionId: "a" }, { childSessionId: "b" }], withdrawnQueueItems: 1, heartbeat: "disarmed" } });
    const out = (await sessionTool("stop_session").handler({ sessionId: "parent", detach: true }, some.ctx)) as Out;
    expect(some.calls[0]).toMatchObject({ path: "/api/sessions/parent/detach", body: { childSessionId: "parent" } });
    expect(out).toMatchObject({ action: "detached", detached: ["a", "b"] });
    expect(out.hint).toMatch(/^Your children keep running/);

    const none = gateway({ status: 200, body: { detached: [], withdrawnQueueItems: 0, heartbeat: "none" } });
    const empty = (await sessionTool("stop_session").handler({ sessionId: "parent", detach: true }, none.ctx)) as Out;
    expect(empty.detached).toEqual([]);
    expect(empty.hint).toMatch(/no children to detach from/);
  });

  it("detach: false re-attaches, reports the child, and says nothing is replayed", async () => {
    const child = { status: "idle", lastActivity: "t", workItem: { id: "ACM-1", status: "in_review" } };
    const { calls, ctx } = gateway({ status: 200, body: { childSessionId: "child", reattached: true, child, suppressedWhileDetached: 3 } });
    const out = (await sessionTool("stop_session").handler({ sessionId: "child", detach: false }, ctx)) as Out;
    expect(calls).toEqual([{ method: "POST", path: "/api/sessions/parent/reattach", body: { childSessionId: "child" } }]);
    expect(out).toMatchObject({ action: "reattached", child });
    expect(out.hint).toMatch(/Nothing it did while detached is replayed \(3 updates dropped\)/);
    expect(out.hint).toMatch(/next report wakes you again/);
  });

  it("detach: false on a child that was not detached is already-attached", async () => {
    const { ctx } = gateway({ status: 200, body: { childSessionId: "child", reattached: false, child: null, suppressedWhileDetached: 0 } });
    const out = (await sessionTool("stop_session").handler({ sessionId: "child", detach: false }, ctx)) as Out;
    expect(out.action).toBe("already-attached");
    expect(out.hint).toMatch(/not detached; nothing changed/);
  });

  it("detach: false on the caller's own id re-attaches every child", async () => {
    const body = { reattached: true, children: [{ childSessionId: "a", reattached: true, suppressedWhileDetached: 1 }, { childSessionId: "b", reattached: true, suppressedWhileDetached: 2 }] };
    const { calls, ctx } = gateway({ status: 200, body });
    const out = (await sessionTool("stop_session").handler({ sessionId: "parent", detach: false }, ctx)) as Out;
    expect(calls[0]).toMatchObject({ path: "/api/sessions/parent/reattach", body: { childSessionId: "parent" } });
    expect(out).toMatchObject({ action: "reattached", children: body.children });
    expect(out.hint).toMatch(/\(3 updates dropped\)/);
  });

  it("passes a refusal through with the gateway's reason, naming the blocking Todos", async () => {
    const error = "Not detached: this session's own Todo waits on ACM-9, which wake it only when they settle, so it would stall.";
    const { ctx } = gateway({ status: 409, body: { error, blockingTodos: ["ACM-9"] } });
    await expect(sessionTool("stop_session").handler({ sessionId: "child", detach: true }, ctx)).rejects.toThrow(/refused \(409\).*ACM-9/);
  });

  it("says which session is not a child on a 404, rather than 'session not found'", async () => {
    const { ctx } = gateway({ status: 404, body: { error: "Session x is not a child of parent" } });
    await expect(sessionTool("stop_session").handler({ sessionId: "x", detach: false }, ctx)).rejects.toThrow(/not a child of parent/);
  });

  it("refuses a non-boolean detach without calling the gateway", async () => {
    const { calls, ctx } = gateway({ status: 200, body: {} });
    await expect(sessionTool("stop_session").handler({ sessionId: "child", detach: "yes" }, ctx)).rejects.toThrow(/detach must be a boolean/);
    expect(calls).toEqual([]);
  });
});

describe("notifyParent", () => {
  const spawned = { id: "s1", engine: "claude", status: "running" };
  const delegated = { workItemId: "ACM-5", sessionId: "d1", engine: "claude", status: "running" };

  it("spawn_session forwards a boolean, and the hint follows the stored state the gateway reports", async () => {
    const off = gateway({ status: 201, body: { ...spawned, notifyParent: false } });
    const out = (await sessionTool("spawn_session").handler({ prompt: "go", notifyParent: false }, off.ctx)) as Out;
    expect(off.calls[0]!.body).toEqual({ prompt: "go", notifyParent: false });
    expect(out.hint).toMatch(/will not wake you; read_session when you want the result/);
    expect(out).toMatchObject({ notifyParent: false });
    expect(out.hint).not.toMatch(/reply wakes you/);

    const on = gateway({ status: 201, body: spawned });
    const wakes = (await sessionTool("spawn_session").handler({ prompt: "go", notifyParent: true }, on.ctx)) as Out;
    expect(on.calls[0]!.body).toEqual({ prompt: "go", notifyParent: true });
    expect(wakes.hint).toMatch(/reply wakes you/);
  });

  it("spawn_session sends nothing when it is omitted, and refuses a non-boolean", async () => {
    const { calls, ctx } = gateway({ status: 201, body: spawned });
    const out = (await sessionTool("spawn_session").handler({ prompt: "go" }, ctx)) as Out;
    expect(calls[0]!.body).toEqual({ prompt: "go" });
    expect(out.hint).toMatch(/reply wakes you/);
    await expect(sessionTool("spawn_session").handler({ prompt: "go", notifyParent: "false" }, ctx)).rejects.toThrow(/notifyParent must be a boolean/);
    expect(calls).toHaveLength(1);
  });

  it("delegate_task forwards a boolean, and the hint names the Todo to read and how to re-attach when the gateway reports it detached", async () => {
    const off = gateway({ status: 201, body: { ...delegated, notifyParent: false } });
    const out = (await delegateTool().handler({ task: "go", employee: "alpha", notifyParent: false }, off.ctx)) as Out;
    expect(off.calls[0]!.body).toEqual({ task: "go", employee: "alpha", notifyParent: false });
    expect(out).toMatchObject({ notifyParent: false });
    expect(out.hint).toMatch(/not listening to it: nothing it does wakes you; read_session or ACM-5 when you want the result/);
    expect(out.hint).toContain('stop_session { sessionId: "d1", detach: false } re-attaches');
    expect(out.hint).not.toMatch(/reply wakes you/);
  });

  it("delegate_task builds the hint from the response, not the argument", async () => {
    // A landing or a replay can find the delegator detached already, though the call named no flag.
    const detachedAlready = gateway({ status: 200, body: { ...delegated, reused: true, notifyParent: false } });
    const out = (await delegateTool().handler({ task: "go", employee: "alpha" }, detachedAlready.ctx)) as Out;
    expect(detachedAlready.calls[0]!.body).toEqual({ task: "go", employee: "alpha" });
    expect(out).toMatchObject({ notifyParent: false });
    expect(out.hint).toMatch(/not listening to it/);
    expect(out.hint).not.toMatch(/reply wakes you/);

    // And the flag the call named does not make the hint say so when the gateway stored nothing.
    const attached = gateway({ status: 201, body: delegated });
    const named = (await delegateTool().handler({ task: "go", employee: "alpha", notifyParent: false }, attached.ctx)) as Out;
    expect(named).not.toHaveProperty("notifyParent");
    expect(named.hint).toMatch(/reply wakes you/);
  });

  it("delegate_task keeps 'reply wakes you' when it is true or omitted, and refuses a non-boolean", async () => {
    const { calls, ctx } = gateway({ status: 201, body: delegated });
    for (const args of [{ task: "go", employee: "alpha" }, { task: "go", employee: "alpha", notifyParent: true }]) {
      expect(((await delegateTool().handler(args, ctx)) as Out).hint).toMatch(/reply wakes you/);
    }
    expect(calls[0]!.body).toEqual({ task: "go", employee: "alpha" });
    await expect(delegateTool().handler({ task: "go", employee: "alpha", notifyParent: "false" }, ctx)).rejects.toThrow(/notifyParent must be a boolean/);
    expect(calls).toHaveLength(2);
  });

  it("delegate_task carries a detach refusal's reason through, with the Todos that block it", async () => {
    const { ctx } = gateway({ status: 409, body: { error: "Not detached: this session's own Todo waits on ACM-9", blockingTodos: ["ACM-9"] } });
    await expect(delegateTool().handler({ task: "go", employee: "alpha", workItemId: "ACM-9", notifyParent: false }, ctx)).rejects.toThrow(/409.*ACM-9/);
  });
});

describe("the argument validator names a wrong type, not a missing value", () => {
  /** The error text of a `tools/call` made through the server's own validation, before any handler runs. */
  async function refusal(tool: HundredfoldMcpTool, args: Record<string, unknown>): Promise<string> {
    const { ctx, calls } = gateway({ status: 200, body: {} });
    const response = await handleMcpRequest({ id: 1, method: "tools/call", params: { name: tool.name, arguments: args } }, [tool], ctx);
    expect(calls).toEqual([]);
    return (response!.result as { content: Array<{ text: string }> }).content[0]!.text;
  }

  it("says notifyParent and detach must be booleans", async () => {
    const wrongType = await refusal(delegateTool(), { task: "go", employee: "alpha", notifyParent: "false" });
    expect(wrongType).toMatch(/notifyParent must be a boolean/);
    expect(wrongType).not.toMatch(/is required/);
    expect(await refusal(sessionTool("spawn_session"), { prompt: "go", notifyParent: 0 })).toMatch(/notifyParent must be a boolean/);
    expect(await refusal(sessionTool("stop_session"), { sessionId: "child", detach: "yes" })).toMatch(/detach must be a boolean/);
  });

  it("still says a missing required argument is required", async () => {
    expect(await refusal(delegateTool(), { employee: "alpha" })).toMatch(/task is required/);
    expect(await refusal(sessionTool("spawn_session"), {})).toMatch(/prompt is required/);
  });
});
