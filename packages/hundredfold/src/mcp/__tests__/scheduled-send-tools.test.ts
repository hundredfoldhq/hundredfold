import { describe, expect, it } from "vitest";
import { buildSessionTools } from "../session-tools.js";
import { CALLER_SESSION_HEADER, TOOL_CALL_HEADER } from "../identity.js";
import { HundredfoldMcpToolError, type HundredfoldMcpContext } from "../toolkit.js";

/**
 * Send-later on `send_to_session` (`at`, `scheduledId`) and `read_session`
 * (`scheduled`): thin wrappers over the scheduled-message routes, checked
 * against a stub gateway for the exact route, method, body and result.
 */

interface Seen { url: string; method: string; body?: unknown; headers: Record<string, string> }
type Responder = (call: Seen) => { status: number; body: unknown };

function stub(responder: Responder, callerSessionId: string | null = "caller") {
  const calls: Seen[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const call: Seen = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      headers: (init?.headers as Record<string, string>) ?? {},
    };
    calls.push(call);
    const { status, body } = responder(call);
    return { status, text: async () => JSON.stringify(body) } as unknown as Response;
  }) as unknown as typeof fetch;
  const ctx: HundredfoldMcpContext = {
    gatewayUrl: "http://127.0.0.1:7777",
    fetchFn,
    callerSessionId: callerSessionId ?? undefined,
    sessionCapability: callerSessionId ? "cap-test" : undefined,
  };
  return { calls, ctx };
}

const tools = buildSessionTools();
const tool = (name: string) => tools.find((candidate) => candidate.name === name)!;
const send = tool("send_to_session");
const AT = "2099-01-01T09:00:00Z";
const row = (over: Record<string, unknown> = {}) => ({ scheduledMessage: { id: "smsg_aaaaaaaaaaaa", sessionId: "target", message: "m", sendAt: AT, status: "pending", ...over } });

describe("send_to_session with `at`", () => {
  it("schedules through the scheduled-messages route and says when and how to change it", async () => {
    const { calls, ctx } = stub(() => ({ status: 201, body: row() }));
    const result = await send.handler({ sessionId: "target", message: "check the deploy", at: AT }, ctx) as Record<string, unknown>;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://127.0.0.1:7777/api/sessions/target/scheduled-messages", body: { message: "check the deploy", sendAt: AT } });
    expect(calls[0].headers[CALLER_SESSION_HEADER]).toBe("caller");
    expect(calls[0].headers[TOOL_CALL_HEADER]).toBeTruthy();
    expect(result).toMatchObject({ status: "scheduled", scheduledId: "smsg_aaaaaaaaaaaa", sessionId: "target", at: AT });
    expect(result.hint).toMatch(/scheduledId\} edits it/);
    expect(result.hint).toMatch(/at:null cancels/);
    expect(result.hint).toMatch(/END YOUR TURN/);
  });

  it("asks for the message, and refuses a scheduled send to itself, before any round trip", async () => {
    const { calls, ctx } = stub(() => ({ status: 201, body: row() }));
    await expect(send.handler({ sessionId: "target", at: AT }, ctx)).rejects.toThrow(/message is required/);
    await expect(send.handler({ sessionId: "caller", message: "m", at: AT }, ctx)).rejects.toThrow(/cannot message your own session/);
    expect(calls).toHaveLength(0);
  });

  it("refuses the options that only make sense for a message sent now", async () => {
    const { calls, ctx } = stub(() => ({ status: 201, body: row() }));
    for (const extra of [{ supersedes: "q1" }, { interrupt: true }, { idempotencyKey: "k" }]) {
      await expect(send.handler({ sessionId: "target", message: "m", at: AT, ...extra }, ctx)).rejects.toThrow(/apply to a message sent now/);
    }
    expect(calls).toHaveLength(0);
  });

  it("passes the gateway's refusal on in its own words", async () => {
    const { ctx } = stub(() => ({ status: 400, body: { error: "sendAt is in the past: send it now instead" } }));
    const failure = await send.handler({ sessionId: "target", message: "m", at: AT }, ctx).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(HundredfoldMcpToolError);
    expect((failure as Error).message).toMatch(/refused \(400\): sendAt is in the past: send it now instead/);
  });

  it("fails closed for a server that lost its identity", async () => {
    const { calls, ctx } = stub(() => ({ status: 201, body: row() }), null);
    await expect(send.handler({ sessionId: "target", message: "m", at: AT }, ctx)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it("rejects an `at` that is not a string", async () => {
    const { calls, ctx } = stub(() => ({ status: 201, body: row() }));
    await expect(send.handler({ sessionId: "target", message: "m", at: 5 }, ctx)).rejects.toThrow(/at must be an ISO 8601 timestamp/);
    expect(calls).toHaveLength(0);
  });
});

describe("send_to_session with `scheduledId`", () => {
  it("edits the text and the time of a scheduled send", async () => {
    const { calls, ctx } = stub(() => ({ status: 200, body: row({ message: "better", sendAt: "2099-01-02T09:00:00Z" }) }));
    const result = await send.handler({ sessionId: "target", scheduledId: "smsg_aaaaaaaaaaaa", message: "better", at: "2099-01-02T09:00:00Z" }, ctx) as Record<string, unknown>;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "PATCH", url: "http://127.0.0.1:7777/api/scheduled-messages/smsg_aaaaaaaaaaaa", body: { message: "better", sendAt: "2099-01-02T09:00:00Z" } });
    expect(result).toMatchObject({ status: "updated", scheduledId: "smsg_aaaaaaaaaaaa", at: "2099-01-02T09:00:00Z" });
  });

  it("changes only what it is given", async () => {
    const { calls, ctx } = stub(() => ({ status: 200, body: row() }));
    await send.handler({ sessionId: "target", scheduledId: "smsg_aaaaaaaaaaaa", at: AT }, ctx);
    await send.handler({ sessionId: "target", scheduledId: "smsg_aaaaaaaaaaaa", message: "only text" }, ctx);
    expect(calls.map((call) => call.body)).toEqual([{ sendAt: AT }, { message: "only text" }]);
  });

  it("cancels with at:null", async () => {
    const { calls, ctx } = stub(() => ({ status: 200, body: row({ status: "cancelled" }) }));
    const result = await send.handler({ sessionId: "target", scheduledId: "smsg_aaaaaaaaaaaa", at: null }, ctx) as Record<string, unknown>;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "DELETE", url: "http://127.0.0.1:7777/api/scheduled-messages/smsg_aaaaaaaaaaaa" });
    expect(result).toMatchObject({ status: "cancelled", scheduledId: "smsg_aaaaaaaaaaaa" });
  });

  it("says a failed send was dismissed rather than cancelled", async () => {
    const { ctx } = stub(() => ({ status: 200, body: { id: "smsg_aaaaaaaaaaaa", dismissed: true } }));
    const result = await send.handler({ sessionId: "target", scheduledId: "smsg_aaaaaaaaaaaa", at: null }, ctx) as Record<string, unknown>;
    expect(result.status).toBe("dismissed");
  });

  it("asks for something to change, and for the id when cancelling", async () => {
    const { calls, ctx } = stub(() => ({ status: 200, body: row() }));
    await expect(send.handler({ sessionId: "target", scheduledId: "smsg_aaaaaaaaaaaa" }, ctx)).rejects.toThrow(/nothing to change/);
    await expect(send.handler({ sessionId: "target", at: null }, ctx)).rejects.toThrow(/pass its scheduledId/);
    expect(calls).toHaveLength(0);
  });

  it("explains a send that is no longer there or no longer pending", async () => {
    const gone = stub(() => ({ status: 404, body: { error: "Not found" } }));
    await expect(send.handler({ sessionId: "target", scheduledId: "smsg_x", at: null }, gone.ctx)).rejects.toThrow(/read_session lists your scheduled sends/);
    const sent = stub(() => ({ status: 409, body: { error: "Only a pending message can be edited; this one is sent." } }));
    await expect(send.handler({ sessionId: "target", scheduledId: "smsg_x", message: "m" }, sent.ctx)).rejects.toThrow(/refused \(409\).*this one is sent/);
  });
});

describe("send_to_session without them", () => {
  it("is the plain send it was: one POST to the message route, message required", async () => {
    const { calls, ctx } = stub(() => ({ status: 200, body: { queueItemId: "q1" } }));
    await expect(send.handler({ sessionId: "target" }, ctx)).rejects.toThrow(/message is required/);
    await send.handler({ sessionId: "target", message: "now" }, ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://127.0.0.1:7777/api/sessions/target/message", body: { message: "now" } });
  });
});

describe("read_session `scheduled`", () => {
  const session = { id: "target", status: "idle", messages: [] };
  const responder: (rows: unknown) => Responder = (rows) => (call) =>
    call.url.endsWith("/scheduled-messages") ? { status: 200, body: { scheduledMessages: rows } } : { status: 200, body: session };

  it("lists the caller's pending sends to the session, with the first 200 characters", async () => {
    const long = "x".repeat(300);
    const { calls, ctx } = stub(responder([
      { id: "smsg_1", sessionId: "target", message: long, sendAt: AT, status: "pending" },
      { id: "smsg_2", sessionId: "target", message: "boom", sendAt: AT, status: "failed" },
    ]));
    const result = await tool("read_session").handler({ sessionId: "target" }, ctx) as { scheduled?: Array<{ id: string; at: string; message: string }> };
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual(["GET /api/sessions/target", "GET /api/sessions/target/scheduled-messages"]);
    expect(result.scheduled).toEqual([{ id: "smsg_1", at: AT, message: long.slice(0, 200) }]);
  });

  it("says nothing about scheduled sends when there are none", async () => {
    const { ctx } = stub(responder([]));
    expect(await tool("read_session").handler({ sessionId: "target" }, ctx)).not.toHaveProperty("scheduled");
  });

  it("still reads the session when the list cannot be had", async () => {
    const refused = stub((call) => call.url.endsWith("/scheduled-messages") ? { status: 404, body: { error: "Not found" } } : { status: 200, body: session });
    expect(await tool("read_session").handler({ sessionId: "target" }, refused.ctx)).toMatchObject({ id: "target", status: "idle" });
    const broken = stub((call) => { if (call.url.endsWith("/scheduled-messages")) throw new Error("down"); return { status: 200, body: session }; });
    expect(await tool("read_session").handler({ sessionId: "target" }, broken.ctx)).toMatchObject({ id: "target" });
  });

  it("does not look for sends to the caller's own session", async () => {
    const { calls, ctx } = stub(() => ({ status: 200, body: { id: "caller", status: "idle", messages: [] } }));
    await tool("read_session").handler({ sessionId: "caller" }, ctx);
    expect(calls).toHaveLength(1);
  });
});
