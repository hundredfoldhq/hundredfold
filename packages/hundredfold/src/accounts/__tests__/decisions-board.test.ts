import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startBoardHarness, type BoardHarness, type Member } from "./board-harness.js";
import { GATEWAY_TOKEN } from "./accounts-harness.js";
import { CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE, ensureSessionCapability } from "../../mcp/identity.js";

/**
 * Decisions on the real request handler and a real HTTP server: who may answer (the operator, an owner of the Todo's board,
 * and nobody else), the first answer winning under 50 concurrent requests, and every contracted response's status and keys.
 */
const sent = vi.hoisted(() => [] as string[]);
vi.mock("../../sessions/callbacks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/callbacks.js")>();
  return { ...actual, deliverClaimedSessionDelivery: async (id: string) => { sent.push(id); return "accepted" as const; } };
});

let h: BoardHarness;
let owner: Member;
let collab: Member;
let viewer: Member;
let outsider: Member;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");

const keys = (value: unknown): string[] => Object.keys(value as object).sort();
// A session carries the gateway's bearer as the MCP tools send it, beside its own verified identity.
const headersOf = (sessionId: string) => ({
  authorization: `Bearer ${GATEWAY_TOKEN}`, [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE, [CALLER_SESSION_HEADER]: sessionId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(sessionId),
});
const OPTIONS = [{ label: "Roll out to everyone", detail: "Fastest" }, { label: "Affected tenants first" }, { label: "Wait" }];
const ask = (sessionId: string, body: Record<string, unknown> = {}) =>
  h.request("POST", "/api/decisions", { headers: headersOf(sessionId), body: { question: "How should the export roll out?", options: OPTIONS, recommended: 2, ...body } });

function executingTodo(title = "Export") {
  const item = store.createWorkItem({ title, department: "ops", assignee: "alice", status: "executing" });
  const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `alice:${Math.random()}`, employee: "alice", connector: "web" });
  store.linkSession(item.id, session.id);
  registry.updateSession(session.id, { status: "running" });
  return { item, session };
}

beforeAll(async () => {
  h = await startBoardHarness({ sessions: true });
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  owner = await h.join("owner@example.test", "owner", "ops", "Olive Owner");
  collab = await h.join("collab@example.test", "collaborator", "ops", "Casey Collab");
  viewer = await h.join("viewer@example.test", "viewer", "ops", "Vic Viewer");
  outsider = await h.join("outsider@example.test", "owner", "design", "Otto Outsider");
}, 90_000);
afterAll(async () => { await h.close(); });

describe("who may answer a Todo decision", () => {
  it("the operator and an owner of the board; a collaborator, a viewer, an outsider and every session are refused", async () => {
    const { item, session } = executingTodo();
    const id = (await ask(session.id, { workItemId: item.id })).body.decision.id as string;
    const answerUrl = `/api/member/decisions/${id}/answer`;

    const refusal = { error: "Only the operator and owners of this board can answer", code: "role" };
    expect(await h.as(collab, "POST", answerUrl, { option: 1, surface: "todo" })).toMatchObject({ status: 403, body: refusal });
    expect(await h.as(viewer, "POST", answerUrl, { option: 1, surface: "todo" })).toMatchObject({ status: 403, body: refusal });
    // A Todo the member cannot read answers as one that does not exist.
    expect(await h.as(outsider, "POST", answerUrl, { option: 1, surface: "todo" })).toMatchObject({ status: 404, body: { error: "Not found", code: "not_found" } });
    expect(await h.request("POST", `/api/decisions/${id}/answer`, { headers: headersOf(session.id), body: { option: 1, surface: "chat" } }))
      .toMatchObject({ status: 403, body: { code: "decision_agents_cannot_answer" } });
    expect(store.getWorkItem(item.id)!.status).toBe("blocked");

    const answered = await h.as(owner, "POST", answerUrl, { option: 3, surface: "todo" });
    expect(answered.status).toBe(200);
    // A member reads their own name and never a user id; the operator reads the id too.
    expect(answered.body.decision.answer.by).toEqual({ name: "Olive Owner" });
    expect(Object.keys(answered.body.decision.asker)).toEqual(["employee"]);
    expect((await h.operator("GET", `/api/decisions/${id}`)).body.decision.answer.by).toEqual({ userId: owner.userId, name: "Olive Owner" });
    expect(store.getWorkItem(item.id)!.status).toBe("executing");
    const event = store.listWorkItemEvents(item.id).filter((e) => e.toStatus === "executing").at(-1)!;
    expect(event.actor).toBe(`user:${owner.userId}`);
  });

  it("each reader is told by the server whether they may answer, and why not", async () => {
    const { item, session } = executingTodo("Viewer reasons");
    const id = (await ask(session.id, { workItemId: item.id })).body.decision.id as string;
    const detailOf = async (m: Member) => (await h.as(m, "GET", `/api/member/todos/${item.id}`)).body;
    const asOwner = await detailOf(owner);
    // The full wire of the open decision, as the owner reads it: options and all, the asker's session key absent.
    expect(asOwner.openDecision).toMatchObject({ id, question: "How should the export roll out?", state: "open", viewer: { canAnswer: true }, target: { kind: "todo", workItemId: item.id } });
    expect(asOwner.openDecision.options.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(asOwner.openDecision.asker)).toEqual(["employee"]);
    expect(JSON.stringify(asOwner)).not.toContain(session.id);
    for (const m of [collab, viewer]) {
      const detail = await detailOf(m);
      expect(detail.openDecision.viewer).toEqual({ canAnswer: false, reason: "Only the operator and owners of this board can answer" });
      const comment = detail.comments.comments.find((c: any) => c.decision);
      expect(comment.decision.id).toBe(id);
      expect(comment.decision.viewer.canAnswer).toBe(false);
      expect(detail.openDecision.options).toEqual(comment.decision.options);
      expect(Object.keys(comment.decision.asker)).toEqual(["employee"]);
      // No raw id reaches a member: not the asker's session, not the comment's session.
      expect(JSON.stringify(detail)).not.toContain(session.id);
    }
    expect((await h.operator("GET", `/api/work-items/${item.id}`)).body.openDecision.viewer).toEqual({ canAnswer: true });
    await h.operator("PUT", `/api/work-items/${item.id}/status`, { status: "executing" });
  });

  it("an agent reads the decision as an agent: the operator's wire, but it can never answer", async () => {
    const { item, session } = executingTodo("Agent reads");
    const asked = await ask(session.id, { workItemId: item.id });
    expect(asked.body.decision.viewer).toEqual({ canAnswer: false, reason: "Agents can't answer decisions" });
    const id = asked.body.decision.id as string;

    const asAgent = (await h.request("GET", `/api/work-items/${item.id}`, { headers: headersOf(session.id) })).body;
    expect(asAgent.openDecision).toMatchObject({ id, state: "open", viewer: { canAnswer: false, reason: "Agents can't answer decisions" }, asker: { sessionId: session.id } });
    const comment = asAgent.comments.comments.find((c: any) => c.decision);
    expect(comment.decision.viewer).toEqual({ canAnswer: false, reason: "Agents can't answer decisions" });
    const comments = (await h.request("GET", `/api/work-items/${item.id}/comments`, { headers: headersOf(session.id) })).body;
    expect(comments.comments.find((c: any) => c.decision).decision.viewer.canAnswer).toBe(false);
    const listed = (await h.request("GET", `/api/work-items?ids=${item.id}`, { headers: headersOf(session.id) })).body;
    expect(listed.workItems[0].openDecision.viewer.canAnswer).toBe(false);

    // The operator, on the same Todo, may.
    const asOperator = (await h.operator("GET", `/api/work-items/${item.id}`)).body;
    expect(asOperator.openDecision.viewer).toEqual({ canAnswer: true });
    await h.operator("PUT", `/api/work-items/${item.id}/status`, { status: "executing" });
  });

  it("a chat decision is the operator's alone: a member is refused whatever their role", async () => {
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `alice:${Math.random()}`, employee: "alice", connector: "web" });
    const id = (await ask(session.id)).body.decision.id as string;
    expect(await h.as(owner, "POST", `/api/member/decisions/${id}/answer`, { option: 1, surface: "chat" }))
      .toMatchObject({ status: 403, body: { code: "decision_operator_only", error: "Only the operator can answer chat decisions" } });
    expect((await h.operator("POST", `/api/decisions/${id}/answer`, { option: 1, surface: "chat" })).status).toBe(200);
  });
});

describe("the first answer wins", () => {
  it("under 50 concurrent answers exactly one is recorded and exactly one delivery is claimed", async () => {
    const { item, session } = executingTodo("Race");
    const id = (await ask(session.id, { workItemId: item.id })).body.decision.id as string;
    sent.length = 0;
    const attempts = Array.from({ length: 50 }, (_, i) => {
      const body = i % 5 === 4 ? { text: `my own way ${i}`, surface: "needs-you" } : { option: (i % 3) + 1, surface: "needs-you" };
      // Forty-five come from the operator and five from the board's owner, through their own route.
      return i % 10 === 9 ? h.as(owner, "POST", `/api/member/decisions/${id}/answer`, body) : h.operator("POST", `/api/decisions/${id}/answer`, body);
    });
    const replies = await Promise.all(attempts);
    const winners = replies.filter((r) => r.status === 200);
    const losers = replies.filter((r) => r.status === 409);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(49);
    for (const loser of losers) {
      expect(loser.body.code).toBe("decision_resolved");
      expect(loser.body.decision.answer).toEqual(winners[0].body.decision.answer);
      expect(loser.body.error).toContain("Already answered:");
    }
    expect(h.db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE source_attempt = ?").pluck().get(`decision:${id}`)).toBe(1);
    expect(sent).toHaveLength(1);
    expect(store.getWorkItem(item.id)!.status).toBe("executing");
    const answered = store.listWorkItemEvents(item.id).filter((e) => e.fromStatus === "blocked" && e.toStatus === "executing");
    expect(answered).toHaveLength(1);
  });
});

describe("the contracted responses: status and keys", () => {
  it("POST /api/decisions, GET, withdraw, answer and the member answer answer as contracts/http-api.md says", async () => {
    const wireKeys = ["asker", "allowOther", "context", "createdAt", "id", "options", "question", "recommended", "state", "target", "viewer"].sort();
    const { item, session } = executingTodo("Contract");
    const chatSession = registry.createSession({ engine: "claude", source: "web", sourceRef: `alice:${Math.random()}`, employee: "alice", connector: "web" });

    const chat = await ask(chatSession.id, { allowOther: true, context: "ctx" });
    expect(chat.status).toBe(201);
    expect(keys(chat.body)).toEqual(["decision"]);
    expect(keys(chat.body.decision)).toEqual(wireKeys);
    expect(chat.body.decision.target).toEqual({ kind: "chat", sessionId: chatSession.id });
    expect(chat.body.decision.options[0]).toEqual({ n: 1, label: "Roll out to everyone", detail: "Fastest" });

    const todo = await ask(session.id, { workItemId: item.id });
    expect(todo.status).toBe(201);
    expect(keys(todo.body.decision.target)).toEqual(["commentId", "kind", "workItemId"]);

    const read = await h.operator("GET", `/api/decisions/${chat.body.decision.id}`);
    expect(read.status).toBe(200);
    expect(keys(read.body)).toEqual(["decision"]);
    expect((await h.operator("GET", "/api/decisions/dec_000000000000")).status).toBe(404);
    expect((await h.request("GET", `/api/decisions/${chat.body.decision.id}`, { headers: headersOf(chatSession.id) })).status).toBe(403);

    const withdrawn = await h.request("POST", `/api/decisions/${chat.body.decision.id}/withdraw`, { headers: headersOf(chatSession.id), body: {} });
    expect(withdrawn.status).toBe(200);
    expect(keys(withdrawn.body.decision)).toEqual([...wireKeys, "withdrawn"].sort());
    expect(withdrawn.body.decision.withdrawn.reason).toBe("asker");
    expect((await h.request("POST", `/api/decisions/${todo.body.decision.id}/withdraw`, { headers: headersOf(chatSession.id), body: {} })).body.code).toBe("decision_not_asker");
    expect((await h.request("POST", "/api/decisions/dec_000000000000/withdraw", { headers: headersOf(chatSession.id), body: {} })).status).toBe(404);
    const again = await h.request("POST", `/api/decisions/${chat.body.decision.id}/withdraw`, { headers: headersOf(chatSession.id), body: {} });
    expect(again.status).toBe(409);
    expect(keys(again.body)).toEqual(["code", "decision", "error"]);

    const answer = async (body: unknown) => h.operator("POST", `/api/decisions/${todo.body.decision.id}/answer`, body);
    const refused: Array<[unknown, string]> = [
      [{ surface: "chat" }, "Write an answer, or pick an option"],
      [{ option: 1, text: "x", surface: "chat" }, "exactly one"],
      [{ option: 9, surface: "chat" }, "option"],
      [{ text: "   ", surface: "chat" }, "Write an answer, or pick an option"],
      [{ text: "x".repeat(2001), surface: "chat" }, "2000"],
      [{ option: 1, surface: "sms" }, "surface"],
    ];
    for (const [body, fragment] of refused) {
      const reply = await answer(body);
      expect([JSON.stringify(body).slice(0, 40), reply.status]).toEqual([JSON.stringify(body).slice(0, 40), 400]);
      expect(reply.body).toMatchObject({ code: "decision_invalid" });
      expect(reply.body.error).toContain(fragment);
    }
    expect((await h.operator("POST", "/api/decisions/dec_000000000000/answer", { option: 1, surface: "chat" })).status).toBe(404);
    const ok = await answer({ text: "ship it Tuesday", surface: "needs-you" });
    expect(ok.status).toBe(200);
    expect(keys(ok.body.decision)).toEqual([...wireKeys, "answer"].sort());
    expect(keys(ok.body.decision.answer)).toEqual(["at", "by", "label", "option", "surface", "text"]);
    expect(ok.body.decision.answer).toMatchObject({ option: null, label: null, text: "ship it Tuesday", by: "operator", surface: "needs-you" });
    const late = await answer({ option: 1, surface: "chat" });
    expect(late.status).toBe(409);
    expect(late.body.error).toMatch(/^Already answered: "ship it Tuesday", by the operator, at /);

    const noOther = await ask(chatSession.id, { allowOther: false });
    const text = await h.operator("POST", `/api/decisions/${noOther.body.decision.id}/answer`, { text: "mine", surface: "chat" });
    expect(text.status).toBe(400);
    expect(text.body.error).toContain("does not allow");
  });
});
