import { describe, expect, it } from "vitest";
import { buildDecisionTools } from "../decision-tools.js";
import { HundredfoldMcpToolError, type HundredfoldMcpContext } from "../toolkit.js";

const [askDecision] = buildDecisionTools();

function stub(status: number, body: unknown, callerSessionId?: string) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    return { status, text: async () => JSON.stringify(body) } as unknown as Response;
  }) as unknown as typeof fetch;
  const ctx: HundredfoldMcpContext = { gatewayUrl: "http://gateway.test", fetchFn, callerSessionId, sessionCapability: callerSessionId ? "cap" : undefined };
  return { calls, ctx };
}

const OPTIONS = [{ label: "Fast", detail: "now" }, { label: "Careful" }];
const decision = { id: "dec_0a1b2c3d4e5f", state: "open", target: { kind: "chat", sessionId: "sess-1" }, question: "q" };

describe("ask_decision", () => {
  it("is one tool for asking and withdrawing, and withdraw alone is a valid call", () => {
    expect(buildDecisionTools().map((t) => t.name)).toEqual(["ask_decision"]);
    expect(askDecision.inputSchema.required ?? []).toEqual([]);
    expect(Object.keys(askDecision.inputSchema.properties).sort()).toEqual(["context", "options", "other", "question", "recommended", "todo", "withdraw"]);
  });

  it("asks in the caller's own chat and tells the model to end its turn", async () => {
    const { calls, ctx } = stub(201, { decision }, "sess-1");
    const result = await askDecision.handler({ question: "q", options: OPTIONS, recommended: 2, context: "c" }, ctx) as { decision: unknown; hint: string };
    expect(calls).toEqual([{ url: "http://gateway.test/api/decisions", method: "POST", body: { question: "q", options: OPTIONS, recommended: 2, context: "c" } }]);
    expect(result.decision).toEqual({ id: decision.id, state: "open", target: decision.target });
    expect(result.hint).toMatch(/End your turn/);
  });

  it("maps `other` and `todo` to the gateway's allowOther and workItemId", async () => {
    const { calls, ctx } = stub(201, { decision }, "sess-1");
    await askDecision.handler({ question: "q", options: OPTIONS, other: false, todo: "ABC-1" }, ctx);
    expect(calls[0].body).toMatchObject({ allowOther: false, workItemId: "ABC-1" });
  });

  it("withdraws by id and ignores the rest", async () => {
    const { calls, ctx } = stub(200, { decision: { ...decision, state: "withdrawn" } }, "sess-1");
    const result = await askDecision.handler({ withdraw: decision.id, question: "ignored", options: OPTIONS }, ctx) as { hint: string };
    expect(calls).toEqual([{ url: `http://gateway.test/api/decisions/${decision.id}/withdraw`, method: "POST", body: {} }]);
    expect(result.hint).toBe("Withdrawn.");
  });

  it("passes the gateway's refusal text through", async () => {
    await expect(askDecision.handler({ question: "q", options: [{ label: "one" }] }, stub(400, { error: "options: 2 to 4 are allowed", code: "decision_invalid" }, "sess-1").ctx))
      .rejects.toThrow(/400.*options: 2 to 4 are allowed/s);
    await expect(askDecision.handler({ question: "q", options: OPTIONS, todo: "ABC-1" }, stub(409, { error: "this Todo already has an open decision dec_x; withdraw it first" }, "sess-1").ctx))
      .rejects.toThrow(/409.*withdraw it first/s);
    await expect(askDecision.handler({ question: "q", options: OPTIONS, todo: "ABC-1" }, stub(403, { error: "only the session executing ABC-1 can ask on it" }, "sess-1").ctx))
      .rejects.toThrow(/403.*only the session executing ABC-1/s);
  });

  it("refuses a call with neither a withdraw nor a question and options, and calls nothing", async () => {
    const { calls, ctx } = stub(201, { decision }, "sess-1");
    await expect(askDecision.handler({}, ctx)).rejects.toBeInstanceOf(HundredfoldMcpToolError);
    await expect(askDecision.handler({ question: "q" }, ctx)).rejects.toBeInstanceOf(HundredfoldMcpToolError);
    expect(calls).toEqual([]);
  });

  it("fails closed without a bound caller identity", async () => {
    const { calls, ctx } = stub(201, { decision });
    await expect(askDecision.handler({ question: "q", options: OPTIONS }, ctx)).rejects.toBeInstanceOf(HundredfoldMcpToolError);
    expect(calls).toEqual([]);
  });
});
