import { describe, expect, it } from "vitest";
import { buildSessionTools } from "../session-tools.js";
import type { HundredfoldMcpContext, HundredfoldMcpTool } from "../toolkit.js";

/** What `send_to_session` forwards of `supersedes` and tells its caller about where the message landed. */

function sendTool(): HundredfoldMcpTool {
  const tool = buildSessionTools().find((t) => t.name === "send_to_session");
  if (!tool) throw new Error("no send_to_session");
  return tool;
}

function gateway(reply: { status: number; body: unknown }) {
  const bodies: unknown[] = [];
  const ctx: HundredfoldMcpContext = {
    gatewayUrl: "http://gateway.test",
    callerSessionId: "sender",
    sessionCapability: "cap-test",
    fetchFn: (async (_url: string | URL, init?: RequestInit) => {
      bodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : undefined);
      return { status: reply.status, text: async () => JSON.stringify(reply.body) } as unknown as Response;
    }) as unknown as typeof fetch,
  };
  return { bodies, ctx };
}

type Out = Record<string, unknown> & { hint: string };

describe("send_to_session supersedes", () => {
  it("forwards supersedes only when given", async () => {
    const plain = gateway({ status: 200, body: { status: "queued", queueItemId: "q1" } });
    await sendTool().handler({ sessionId: "b", message: "hi" }, plain.ctx);
    expect(plain.bodies[0]).toEqual({ message: "hi" });

    const replacing = gateway({ status: 200, body: { status: "queued", queueItemId: "q2", superseded: "withdrawn" } });
    await sendTool().handler({ sessionId: "b", message: "hi again", supersedes: "q1" }, replacing.ctx);
    expect(replacing.bodies[0]).toEqual({ message: "hi again", supersedes: "q1" });
  });

  it("tells a sender whose target is mid-turn how to take the message back, and how many of its are queued", async () => {
    const { ctx } = gateway({ status: 200, body: { status: "queued", queueItemId: "q2", targetRunning: true, queuedFromYou: 2 } });
    const out = (await sendTool().handler({ sessionId: "b", message: "m" }, ctx)) as Out;
    expect(out).toMatchObject({ status: "queued", queueId: "q2", targetRunning: true, queuedFromYou: 2 });
    expect(out.hint).toMatch(/mid-turn/);
    expect(out.hint).toMatch(/2 of yours are queued/);
    expect(out.hint).toMatch(/supersedes=queueId/);
  });

  it("says nothing about waiting when the target is idle", async () => {
    const { ctx } = gateway({ status: 200, body: { status: "queued", queueItemId: "q3", targetRunning: false, queuedFromYou: 1 } });
    const out = (await sendTool().handler({ sessionId: "b", message: "m" }, ctx)) as Out;
    expect(out.hint).not.toMatch(/mid-turn|supersedes/);
  });

  it("reports whether the replaced message was withdrawn or had already left the queue", async () => {
    const withdrawn = gateway({ status: 200, body: { status: "queued", queueItemId: "q4", targetRunning: true, queuedFromYou: 1, superseded: "withdrawn" } });
    expect(((await sendTool().handler({ sessionId: "b", message: "m", supersedes: "q1" }, withdrawn.ctx)) as Out).hint).toMatch(/withdrawn unread/);

    const late = gateway({ status: 200, body: { status: "queued", queueItemId: "q5", targetRunning: true, queuedFromYou: 1, superseded: "too-late" } });
    expect(((await sendTool().handler({ sessionId: "b", message: "m", supersedes: "q1" }, late.ctx)) as Out).hint).toMatch(/already left the queue/);
  });

  it("does not call an identical resend a new message", async () => {
    const { ctx } = gateway({ status: 200, body: { status: "duplicate", queueItemId: "q2", superseded: "withdrawn" } });
    const out = (await sendTool().handler({ sessionId: "b", message: "beta", supersedes: "q1" }, ctx)) as Out;
    expect(out).toMatchObject({ status: "duplicate", queueId: "q2" });
    expect(out.hint).toMatch(/Not queued again/);
    expect(out.hint).toMatch(/withdrawn unread/);
  });

  it("passes the gateway's refusal of a foreign id through readable", async () => {
    const { ctx } = gateway({ status: 400, body: { error: 'supersedes "q9" is not a message you sent to this session' } });
    await expect(sendTool().handler({ sessionId: "b", message: "m", supersedes: "q9" }, ctx)).rejects.toThrow(
      /rejected \(400\).*not a message you sent/,
    );
  });
});

describe("send_to_session idempotencyKey", () => {
  it("forwards the key only when given", async () => {
    const plain = gateway({ status: 200, body: { status: "queued" } });
    await sendTool().handler({ sessionId: "b", message: "hi" }, plain.ctx);
    expect(plain.bodies[0]).toEqual({ message: "hi" });

    const keyed = gateway({ status: 200, body: { status: "queued" } });
    await sendTool().handler({ sessionId: "b", message: "hi", idempotencyKey: "k-1" }, keyed.ctx);
    expect(keyed.bodies[0]).toEqual({ message: "hi", idempotencyKey: "k-1" });
  });

  it("tells a caller whose send timed out that it may have landed, and how to retry it safely", async () => {
    const hang = { ...gateway({ status: 200, body: {} }).ctx, timeoutMs: 20, fetchFn: (() => new Promise(() => {})) as unknown as typeof fetch };

    const keyed = sendTool().handler({ sessionId: "b", message: "hi", idempotencyKey: "k-9" }, hang);
    await expect(keyed).rejects.toThrow(/timed out after 20ms/);
    await expect(sendTool().handler({ sessionId: "b", message: "hi", idempotencyKey: "k-9" }, hang)).rejects.toThrow(
      // The general warning leaves room for the repeat that the key makes safe.
      /unless you know a repeat is safe.*may already be queued.*same idempotencyKey \("k-9"\): a repeat of one key lands once/s,
    );
    await expect(sendTool().handler({ sessionId: "b", message: "hi" }, hang)).rejects.toThrow(
      /may already be queued.*read_session.*Pass an idempotencyKey/s,
    );
  });

  it("does not add that advice to a refusal the gateway answered", async () => {
    const { ctx } = gateway({ status: 409, body: { error: "session is stopped" } });
    await expect(sendTool().handler({ sessionId: "b", message: "m", idempotencyKey: "k" }, ctx)).rejects.not.toThrow(/may already be queued/);
  });
});

