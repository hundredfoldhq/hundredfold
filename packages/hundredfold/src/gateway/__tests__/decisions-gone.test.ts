import { beforeAll, describe, expect, it, vi } from "vitest";
import { decisionTestHome, loadDecisionHarness } from "./decision-harness.js";

decisionTestHome("hundredfold-decisions-gone-");

const sent = vi.hoisted(() => [] as string[]);
vi.mock("../../sessions/callbacks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/callbacks.js")>();
  return { ...actual, deliverClaimedSessionDelivery: async (id: string) => { sent.push(id); return "accepted" as const; } };
});

let h: Awaited<ReturnType<typeof loadDecisionHarness>>;
let detachments: typeof import("../../work-items/todo-detachments.js");
let service: typeof import("../../decisions/service.js");
beforeAll(async () => {
  h = await loadDecisionHarness();
  detachments = await import("../../work-items/todo-detachments.js");
  service = await import("../../decisions/service.js");
  service.setDecisionContextProvider(() => h.context);
}, 90_000);

/** A session working a Todo is linked to it and cannot be deleted; one that was unlinked first (or never linked) can. */
function deleteAsker(sessionId: string): void {
  h.db.prepare("UPDATE sessions SET work_item_id = NULL WHERE id = ?").run(sessionId);
  expect(h.registry.deleteSession(sessionId)).toBe(true);
}

const GONE = { status: 410, body: { code: "decision_asker_gone", error: "The session that asked this is gone" } };
const ownerSessions = (todoId: string) => h.registry.listSessionsByWorkItem(todoId).filter((s) => s.employee === "alpha");

describe("a chat decision whose asker is gone", () => {
  it.each([
    ["deleted", (id: string) => h.registry.deleteSession(id)],
    ["archived", (id: string) => h.registry.archiveSession(id)],
    ["in error", (id: string) => h.registry.updateSession(id, { status: "error" })],
  ])("is refused 410 and stays open when the asker is %s", async (_name, end) => {
    const asker = h.employeeSession("alpha");
    const id = (await h.ask(asker.id)).body.decision.id as string;
    end(asker.id);
    const res = await h.answer(id, { option: 1 });
    expect(res).toMatchObject(GONE);
    expect(res.body.decision.state).toBe("open");
    expect(h.rowOf(id)!.state).toBe("open");
    expect(h.deliveries(id)).toHaveLength(0);
  });

  it("is refused 410 when the operator detached the asker from a Todo", async () => {
    const { item, session } = h.executingTodo("alpha", "detached chat asker");
    const id = (await h.ask(session.id)).body.decision.id as string;
    expect(detachments.detachSessionFromTodo({ todoId: item.id, sessionId: session.id, by: "operator" }).ok).toBe(true);
    expect(await h.answer(id, { option: 1 })).toMatchObject(GONE);
  });

  it("is delivered when the operator merely stopped the asker: a deliberate answer resumes it", async () => {
    const asker = h.employeeSession("alpha");
    const id = (await h.ask(asker.id)).body.decision.id as string;
    h.registry.updateSession(asker.id, { status: "interrupted" });
    expect((await h.answer(id, { option: 1 })).status).toBe(200);
    expect(h.deliveries(id)).toHaveLength(1);
  });
});

describe("a Todo decision whose asker is gone", () => {
  it("is recorded and delivered to the Todo's owner, in a session linked to it, when the asker was deleted", async () => {
    const { item, session } = h.executingTodo("alpha", "deleted asker");
    const id = (await h.ask(session.id, { workItemId: item.id })).body.decision.id as string;
    deleteAsker(session.id);
    const res = await h.answer(id, { option: 2, surface: "needs-you" });
    expect(res.status).toBe(200);
    expect(h.store.getWorkItem(item.id)!.status).toBe("executing");
    const [owner] = ownerSessions(item.id);
    expect(owner).toBeDefined();
    expect(owner.id).not.toBe(session.id);
    expect(h.rowOf(id)!.delivered_to).toBe(owner.id);
    const prompt = h.registry.getMessages(owner.id).find((m) => m.role === "user")!.content;
    expect(prompt).toContain(`Decision ${id} answered by the operator (needs-you): 2 · Affected tenants first.`);
    expect(prompt).toContain(`You own ${item.id}; its asker session is gone.`);
  });

  it("is delivered to the Todo's owner when the asker was detached from the Todo", async () => {
    const { item, session } = h.executingTodo("alpha", "detached asker");
    const id = (await h.ask(session.id, { workItemId: item.id })).body.decision.id as string;
    expect(detachments.detachSessionFromTodo({ todoId: item.id, sessionId: session.id, by: "operator" }).ok).toBe(true);
    const res = await h.answer(id, { option: 1 });
    expect(res.status).toBe(200);
    const owner = h.rowOf(id)!.delivered_to as string;
    expect(owner).toBeTruthy();
    expect(owner).not.toBe(session.id);
    // Nothing was delivered to the detached session.
    expect(h.db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'decision-answer'").pluck().get(session.id)).toBe(0);
  });

  it("goes into the owner's live session when it has one", async () => {
    const item = h.store.createWorkItem({ title: "owner live", assignee: "alpha", status: "executing" });
    const asker = h.executing(item.id, "bravo");
    const owner = h.employeeSession("alpha");
    h.store.linkSession(item.id, owner.id, "operator", "review");
    h.registry.updateSession(owner.id, { status: "running" });
    const id = (await h.ask(asker.id, { workItemId: item.id })).body.decision.id as string;
    deleteAsker(asker.id);
    sent.length = 0;
    expect((await h.answer(id, { option: 3 })).status).toBe(200);
    const rows = h.deliveries(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target_session_id: owner.id, source_kind: "work-item", source_id: item.id });
    expect(JSON.parse(rows[0].payload).message).toContain(`You own ${item.id}; its asker session is gone.`);
    expect(sent).toEqual([rows[0].id]);
  });

  it("is delivered after a boot when the stop came before the owner could be woken", async () => {
    const { item, session } = h.executingTodo("alpha", "wake cut short");
    const id = (await h.ask(session.id, { workItemId: item.id })).body.decision.id as string;
    deleteAsker(session.id);
    // The answer is committed with its owner still to wake: no provider, as when the gateway stops at that point.
    service.setDecisionContextProvider(undefined);
    expect((await h.answer(id, { option: 1 })).status).toBe(200);
    expect(h.rowOf(id)!.delivered_to).toBeNull();
    expect(ownerSessions(item.id)).toHaveLength(0);

    service.setDecisionContextProvider(() => h.context);
    expect(service.redeliverPendingOwnerAnswers(h.context)).toBe(1);
    expect(h.rowOf(id)!.delivered_to).toBeTruthy();
    expect(ownerSessions(item.id)).toHaveLength(1);
    // A second boot finds nothing to do.
    expect(service.redeliverPendingOwnerAnswers(h.context)).toBe(0);
    expect(ownerSessions(item.id)).toHaveLength(1);
  });
});
