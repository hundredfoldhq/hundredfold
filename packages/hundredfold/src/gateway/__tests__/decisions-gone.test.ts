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
  h.run("UPDATE sessions SET work_item_id = NULL WHERE id = ?", sessionId);
  expect(h.registry.deleteSession(sessionId)).toBe(true);
}

const GONE = { status: 410, body: { code: "decision_asker_gone", error: "The session that asked this is gone" } };
const ownerSessions = (todoId: string) => h.registry.listSessionsByWorkItem(todoId).filter((s) => s.employee === "alpha");

describe("a chat decision whose asker is gone", () => {
  it.each([
    ["deleted", (id: string) => h.registry.deleteSession(id)],
    ["archived", (id: string) => h.registry.archiveSession(id)],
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

  it("is delivered when the asker was detached from some Todo: detachment is a Todo's matter, the chat is still live", async () => {
    const { item, session } = h.executingTodo("alpha", "detached chat asker");
    const id = (await h.ask(session.id)).body.decision.id as string;
    expect(detachments.detachSessionFromTodo({ todoId: item.id, sessionId: session.id, by: "operator" }).ok).toBe(true);
    const res = await h.answer(id, { option: 1 });
    expect(res.status).toBe(200);
    expect(h.rowOf(id)!.state).toBe("answered");
    expect(h.deliveries(id)).toHaveLength(1);
    expect(h.rowOf(id)!.delivered_to).toBe(session.id);
  });

  it.each(["interrupted", "error"] as const)("is delivered when the asker is merely %s: a deliberate answer resumes it", async (status) => {
    const asker = h.employeeSession("alpha");
    const id = (await h.ask(asker.id)).body.decision.id as string;
    h.registry.updateSession(asker.id, { status });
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
    expect(h.scalar("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'decision-answer'", session.id)).toBe(0);
  });

  it("cannot be withdrawn by an asker the operator detached from the Todo: it stays open and the Todo stays blocked", async () => {
    const { item, session } = h.executingTodo("alpha", "detached withdrawer");
    const id = (await h.ask(session.id, { workItemId: item.id })).body.decision.id as string;
    expect(detachments.detachSessionFromTodo({ todoId: item.id, sessionId: session.id, by: "operator" }).ok).toBe(true);
    const res = await h.withdraw(session.id, id);
    expect(res).toMatchObject({ status: 403, body: { code: "decision_not_executing" } });
    expect(h.rowOf(id)!.state).toBe("open");
    expect(h.store.getWorkItem(item.id)!.status).toBe("blocked");
    // The operator's answer still reaches the Todo's owner.
    expect((await h.answer(id, { option: 1 })).status).toBe(200);
    expect(h.store.getWorkItem(item.id)!.status).toBe("executing");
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

  describe("the boot sweep leaves an answer alone once it is not worth delivering", () => {
    async function answeredUndelivered(title: string) {
      const { item, session } = h.executingTodo("alpha", title);
      const id = (await h.ask(session.id, { workItemId: item.id })).body.decision.id as string;
      deleteAsker(session.id);
      service.setDecisionContextProvider(undefined);
      expect((await h.answer(id, { option: 1 })).status).toBe(200);
      service.setDecisionContextProvider(() => h.context);
      expect(h.rowOf(id)!.delivered_to).toBeNull();
      return { item, id };
    }

    it("skips and stamps an answer whose Todo has been closed, once, without waking anyone", async () => {
      const { item, id } = await answeredUndelivered("closed meanwhile");
      h.run("UPDATE work_items SET status = 'done' WHERE id = ?", item.id);
      expect(service.redeliverPendingOwnerAnswers(h.context)).toBe(0);
      expect(h.rowOf(id)!.delivered_to).toBe("skipped:todo-closed");
      expect(ownerSessions(item.id)).toHaveLength(0);
      expect(service.redeliverPendingOwnerAnswers(h.context)).toBe(0);
    });

    it("skips and stamps an answer older than a week, and still delivers a recent one", async () => {
      const old = await answeredUndelivered("answered long ago");
      const recent = await answeredUndelivered("answered just now");
      h.run("UPDATE decisions SET answered_at = ? WHERE id = ?", new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(), old.id);
      expect(service.redeliverPendingOwnerAnswers(h.context)).toBe(1);
      expect(h.rowOf(old.id)!.delivered_to).toBe("skipped:expired");
      expect(ownerSessions(old.item.id)).toHaveLength(0);
      expect(h.rowOf(recent.id)!.delivered_to).toBeTruthy();
      expect(h.rowOf(recent.id)!.delivered_to).not.toMatch(/^skipped:/);
    });
  });
});
