import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decisionTestHome, loadDecisionHarness, sessionHeaders } from "./decision-harness.js";

decisionTestHome("hundredfold-decisions-todo-");

const sent = vi.hoisted(() => [] as string[]);
vi.mock("../../sessions/callbacks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/callbacks.js")>();
  return { ...actual, deliverClaimedSessionDelivery: async (id: string) => { sent.push(id); return "accepted" as const; } };
});

let h: Awaited<ReturnType<typeof loadDecisionHarness>>;
beforeAll(async () => { h = await loadDecisionHarness(); }, 90_000);
beforeEach(() => { sent.length = 0; });

const cardOf = (sessionId: string, id: string) => h.registry.getMessages(sessionId).flatMap((m) => m.blocks ?? []).find((b) => b.id === id);
const askOn = (todoId: string, sessionId: string, body: Record<string, unknown> = {}) => h.ask(sessionId, { workItemId: todoId, ...body });
const statusOf = (todoId: string) => h.store.getWorkItem(todoId)!.status;
const operatorMove = (todoId: string, status: string) => h.call("PUT", `/api/work-items/${todoId}/status`, { status });

describe("the comment that holds a decision", () => {
  const commentUrl = (todoId: string, commentId: string) => `/api/work-items/${todoId}/comments/${commentId}`;

  it("cannot be deleted while the decision is open, nor edited at any time; once resolved it deletes normally and the decision stays", async () => {
    const { item, session } = h.executingTodo();
    const asked = (await askOn(item.id, session.id)).body.decision;
    const url = commentUrl(item.id, asked.target.commentId);

    const refusedDelete = await h.call("DELETE", url, {});
    expect(refusedDelete).toMatchObject({ status: 409, body: { code: "decision_open", error: "Withdraw or answer the decision first" } });
    const refusedEdit = await h.call("PATCH", url, { body: "A different question?" });
    expect(refusedEdit).toMatchObject({ status: 409, body: { code: "decision_comment" } });
    // Nothing changed: the Todo still waits on a visible blocker and the decision is still open.
    expect(statusOf(item.id)).toBe("blocked");
    const detail = (await h.call("GET", `/api/work-items/${item.id}`, {})).body;
    const comment = detail.comments.comments.find((c: any) => c.id === asked.target.commentId);
    expect(comment.deletedAt ?? null).toBeNull();
    expect(comment.body).toContain("2. Affected tenants first (recommended)");
    expect(detail.openDecision).toMatchObject({ id: asked.id, state: "open" });

    // Withdrawn: the comment may go, the decision row stays.
    expect((await h.withdraw(session.id, asked.id)).status).toBe(200);
    expect((await h.call("PATCH", url, { body: "Still not editable" })).status).toBe(409);
    expect((await h.call("DELETE", url, {})).status).toBe(200);
    expect(h.rowOf(asked.id)).toMatchObject({ state: "withdrawn" });
    expect((await h.read(asked.id)).status).toBe(200);
  });

  it("deletes normally after an answer", async () => {
    const { item, session } = h.executingTodo();
    const asked = (await askOn(item.id, session.id)).body.decision;
    expect((await h.answer(asked.id, { option: 1, surface: "needs-you" })).status).toBe(200);
    expect((await h.call("DELETE", commentUrl(item.id, asked.target.commentId), {})).status).toBe(200);
    expect(h.rowOf(asked.id)).toMatchObject({ state: "answered" });
  });
});

describe("asking again and again on one Todo", () => {
  it("is the ordinary block-loop breaker: the third needs_input block is recorded as an escalation and the Todo still waits on the decision", async () => {
    const { item, session } = h.executingTodo();
    for (let round = 0; round < 2; round++) {
      const id = (await askOn(item.id, session.id)).body.decision.id;
      expect((await h.answer(id, { option: 1, surface: "needs-you" })).status).toBe(200);
      expect(statusOf(item.id)).toBe("executing");
    }
    const third = await askOn(item.id, session.id);
    expect(third.status).toBe(201);
    expect(statusOf(item.id)).toBe("blocked");
    const events = h.store.listWorkItemEvents(item.id).filter((e) => e.toStatus === "blocked");
    expect(events.map((e) => e.kind)).toEqual(["status_change", "status_change", "escalated"]);
    expect(events.at(-1)!.detail).toMatchObject({ reason: "block_loop_detected", blockKind: "needs_input", blockerCommentId: third.body.decision.target.commentId });
    // The decision is still the thing the Todo waits on, and still answerable.
    const detail = (await h.call("GET", `/api/work-items/${item.id}`, {})).body;
    expect(detail.openDecision).toMatchObject({ id: third.body.decision.id, state: "open" });
    expect((await h.answer(third.body.decision.id, { option: 2, surface: "needs-you" })).status).toBe(200);
    expect(statusOf(item.id)).toBe("executing");
  });
});

describe("asking a decision on a Todo", () => {
  it("blocks the Todo on the decision's comment, in one step, as an ordinary needs_input stop", async () => {
    const { item, session } = h.executingTodo();
    const res = await askOn(item.id, session.id);
    expect(res.status).toBe(201);
    const decision = res.body.decision;
    expect(decision.target).toMatchObject({ kind: "todo", workItemId: item.id });
    expect(statusOf(item.id)).toBe("blocked");

    const detail = (await h.call("GET", `/api/work-items/${item.id}`, {})).body;
    expect(detail.blockReason).toMatchObject({ text: "How should the streaming export roll out?", source: "comment", commentId: decision.target.commentId });
    expect(detail.openDecision).toMatchObject({ id: decision.id, state: "open", viewer: { canAnswer: true }, options: decision.options, asker: decision.asker, target: decision.target });
    expect(detail.attentionLane).toBe("operator");
    expect(detail.unblockHint).toMatchObject({ who: "@operator" });
    const event = detail.events.filter((e: any) => e.toStatus === "blocked").at(-1);
    expect(event.detail.blockerCommentId).toBe(decision.target.commentId);
    expect(h.scalar("SELECT kind FROM work_item_blocks WHERE work_item_id = ?", item.id)).toBe("needs_input");

    const comment = detail.comments.comments.find((c: any) => c.id === decision.target.commentId);
    expect(comment.decision.id).toBe(decision.id);
    expect(comment.body).toContain("2. Affected tenants first (recommended)");
    // The same decision is a card in the asker's chat.
    expect(cardOf(session.id, decision.id)?.type).toBe("decision");
  });

  it("is answered from the Todo: it moves on, and one delivery names the answer", async () => {
    const { item, session } = h.executingTodo();
    const id = (await askOn(item.id, session.id)).body.decision.id;
    const res = await h.answer(id, { option: 2, surface: "needs-you" });
    expect(res.status).toBe(200);
    expect(statusOf(item.id)).toBe("executing");
    expect(h.store.getWorkItem(item.id)!.status).toBe("executing");
    const rows = h.deliveries(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target_session_id: session.id, source_kind: "work-item", source_id: item.id, delivery_kind: "decision-answer" });
    expect(JSON.parse(rows[0].payload).message).toContain("answered by the operator (needs-you): 2 · Affected tenants first.");
    expect(cardOf(session.id, id)).toMatchObject({ status: "done", payload: { state: "answered" } });
    const detail = (await h.call("GET", `/api/work-items/${item.id}`, {})).body;
    expect(detail.openDecision).toBeUndefined();
    expect(detail.comments.comments.find((c: any) => c.id === res.body.decision.target.commentId).decision.state).toBe("answered");
  });

  it("is withdrawn by its asker: the Todo goes back to executing and a later answer reads why", async () => {
    const { item, session } = h.executingTodo();
    const id = (await askOn(item.id, session.id)).body.decision.id;
    const res = await h.withdraw(session.id, id);
    expect(res.status).toBe(200);
    expect(res.body.decision.withdrawn).toMatchObject({ reason: "asker" });
    expect(statusOf(item.id)).toBe("executing");
    expect(cardOf(session.id, id)).toMatchObject({ status: "done", payload: { state: "withdrawn" } });
    const late = await h.answer(id, { option: 1 });
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: "decision_resolved", error: "This decision was withdrawn by the agent" });
    expect(h.deliveries(id)).toHaveLength(0);
  });

  it("is withdrawn when the operator moves the Todo out of blocked by hand, and when it is closed", async () => {
    const moved = h.executingTodo("alpha", "moved");
    const movedId = (await askOn(moved.item.id, moved.session.id)).body.decision.id;
    expect((await operatorMove(moved.item.id, "executing")).status).toBe(200);
    expect(h.rowOf(movedId)).toMatchObject({ state: "withdrawn", withdrawn_reason: "todo-moved" });
    expect(cardOf(moved.session.id, movedId)).toMatchObject({ status: "done", payload: { state: "withdrawn", withdrawn: { reason: "todo-moved" } } });
    expect((await h.answer(movedId, { option: 1 })).status).toBe(409);

    const closed = h.executingTodo("alpha", "closed");
    const closedId = (await askOn(closed.item.id, closed.session.id)).body.decision.id;
    expect((await operatorMove(closed.item.id, "done")).status).toBe(200);
    expect(h.rowOf(closedId)).toMatchObject({ state: "withdrawn", withdrawn_reason: "todo-closed" });
  });

  it("is open and answerable again when the close that withdrew it is undone", async () => {
    const { item, session } = h.executingTodo("alpha", "undone");
    const id = (await askOn(item.id, session.id)).body.decision.id;
    await operatorMove(item.id, "done");
    expect((await h.call("PUT", `/api/work-items/${item.id}/status`, { status: "blocked", undoClose: true })).status).toBe(200);
    expect(h.rowOf(id)).toMatchObject({ state: "open", withdrawn_reason: null, withdrawn_at: null });
    expect(cardOf(session.id, id)).toMatchObject({ status: "waiting", payload: { state: "open" } });
    expect((await h.answer(id, { option: 1, surface: "needs-you" })).status).toBe(200);
    expect(statusOf(item.id)).toBe("executing");
  });

  it("is withdrawn when the agent moves the Todo itself", async () => {
    const { item, session } = h.executingTodo();
    const id = (await askOn(item.id, session.id)).body.decision.id;
    const res = await h.call("POST", `/api/work-items/${item.id}/status`, { status: "executing" }, sessionHeaders(session.id));
    expect(res.status).toBe(200);
    expect(h.rowOf(id)).toMatchObject({ state: "withdrawn", withdrawn_reason: "todo-moved" });
  });
});

describe("the operator's Needs-you feed", () => {
  const queue = async (who: string) => ((await h.call("GET", `/api/work-items?needsAttentionFor=${who}&limit=100`, {})).body.workItems as Array<{ id: string; openDecision?: { id: string; question: string; state: string } }>);

  it("holds a Todo blocked on an open decision whoever it is assigned to, and drops it when the decision resolves", async () => {
    const { item, session } = h.executingTodo("alpha", "assigned to an agent");
    const plain = h.executingTodo("alpha", "plainly blocked");
    expect((await h.call("POST", `/api/work-items/${plain.item.id}/status`, { status: "blocked" }, sessionHeaders(plain.session.id))).status).toBeLessThan(500);
    const id = (await askOn(item.id, session.id)).body.decision.id;

    const mine = await queue("me");
    expect(mine.find((row) => row.id === item.id)?.openDecision).toMatchObject({ id, state: "open", question: "How should the streaming export roll out?" });
    // The feed is the operator's: an ordinary block on an employee's Todo is still that employee's to chase, not a decision.
    expect(mine.some((row) => row.id === plain.item.id)).toBe(false);
    // The employee's own queue is as it was.
    expect((await queue("alpha")).some((row) => row.id === item.id)).toBe(true);

    expect((await h.withdraw(session.id, id)).status).toBe(200);
    expect((await queue("me")).some((row) => row.id === item.id)).toBe(false);
  });
});

describe("what is not an answer", () => {
  it("a plain reply under the decision comment answers nothing: the Todo stays blocked and the decision open", async () => {
    const { item, session } = h.executingTodo("alpha", "plain reply");
    const asked = (await askOn(item.id, session.id)).body.decision;
    const reply = await h.call("POST", `/api/work-items/${item.id}/comments`, { body: "Let's talk about it", parentCommentId: asked.target.commentId });
    expect(reply.status).toBe(201);
    expect(statusOf(item.id)).toBe("blocked");
    expect(h.rowOf(asked.id)).toMatchObject({ state: "open" });
    expect(h.deliveries(asked.id)).toHaveLength(0);
  });

  it("free text the chat cannot carry is refused and leaves the decision open", async () => {
    const { item, session } = h.executingTodo("alpha", "unsafe text");
    const id = (await askOn(item.id, session.id)).body.decision.id;
    const res = await h.answer(id, { text: "see javascript:alert(1)" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("decision_invalid");
    expect(h.rowOf(id)).toMatchObject({ state: "open" });
    expect(statusOf(item.id)).toBe("blocked");
    expect(h.deliveries(id)).toHaveLength(0);
  });
});

describe("refusals when asking", () => {
  it("names the reason: a session that is not executing the Todo, an unknown Todo, a second open decision", async () => {
    const { item, session } = h.executingTodo();
    const other = h.employeeSession("bravo");
    const notExecuting = await askOn(item.id, other.id);
    expect(notExecuting.status).toBe(403);
    expect(notExecuting.body).toMatchObject({ code: "decision_not_executing", error: `only the session executing ${item.id} can ask on it` });

    const backlog = h.store.createWorkItem({ title: "not started", assignee: "alpha" });
    expect((await askOn(backlog.id, session.id)).body.code).toBe("decision_not_executing");
    expect((await askOn("ZZZ-99999", session.id)).status).toBe(404);

    const first = await askOn(item.id, session.id);
    expect(first.status).toBe(201);
    const second = await askOn(item.id, session.id);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: "decision_open", decision: { id: first.body.decision.id } });
    expect(second.body.error).toContain(`open decision ${first.body.decision.id}`);
    // Another session is told nothing of the open one.
    expect((await askOn(item.id, other.id)).body.decision).toBeUndefined();
  });

  it("refuses an operator, an unverified caller and a break of any limit, naming the field", async () => {
    const asker = h.employeeSession("alpha");
    const operator = await h.call("POST", "/api/decisions", { question: "q", options: [{ label: "a" }, { label: "b" }] });
    expect(operator.status).toBe(403);
    expect(operator.body.code).toBe("decision_session_only");

    const bad = async (body: Record<string, unknown>, field: string) => {
      const res = await h.ask(asker.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe("decision_invalid");
      expect(res.body.error).toContain(field);
    };
    await bad({ question: "" }, "question");
    await bad({ question: "x".repeat(301) }, "question");
    await bad({ options: [{ label: "only one" }] }, "options");
    await bad({ options: [1, 2, 3, 4, 5].map((n) => ({ label: `o${n}` })) }, "options");
    await bad({ options: [{ label: "A" }, { label: "a" }] }, "distinct");
    await bad({ options: [{ label: "x".repeat(81) }, { label: "b" }] }, "label");
    await bad({ options: [{ label: "a", detail: "d".repeat(201) }, { label: "b" }] }, "detail");
    await bad({ context: "c".repeat(1001) }, "context");
    await bad({ recommended: 3, options: [{ label: "a" }, { label: "b" }] }, "recommended");
    await bad({ options: [{ label: "a" }, { label: "<script>x</script>" }] }, "cannot carry");
    expect(h.scalar("SELECT COUNT(*) FROM decisions WHERE asker_session_id = ?", asker.id)).toBe(0);
  });
});
