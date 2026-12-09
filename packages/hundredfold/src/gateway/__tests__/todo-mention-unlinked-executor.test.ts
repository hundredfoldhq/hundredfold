import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMentionHarness, mentionTestHome, sessionHeaders } from "./todo-mentions-harness.js";
import { listWorkItemEvents } from "../../work-items/event-log.js";
import { listWorkItemRuns } from "../../work-items/runs.js";

// A session busy on one Todo that starts another by setting its status is linked
// to the second by nothing. A mention of its employee on that Todo lands in the
// session itself: it is the one doing the work, and it cannot be relinked while
// it is on the first Todo, so a new session beside it would run the Todo twice.
mentionTestHome("hundredfold-todo-mention-unlinked-");

vi.mock("../../sessions/callbacks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/callbacks.js")>();
  return { ...actual, deliverClaimedSessionDelivery: async () => "accepted" as const };
});

let h: Awaited<ReturnType<typeof loadMentionHarness>>;
beforeAll(async () => {
  h = await loadMentionHarness();
});
beforeEach(() => {
  vi.clearAllMocks();
});

/** A worker session running on an open Todo of its own. */
function busyWorker(employee = "worker") {
  const open = h.store.createWorkItem({ title: "open work", assignee: employee, status: "executing" });
  const session = h.employeeSession(employee, "busy");
  h.store.linkSession(open.id, session.id, null, "execute");
  h.registry.updateSession(session.id, { status: "running" });
  return { open, session: h.registry.getSession(session.id)! };
}

const post = (path: string, body: unknown, sessionId: string) => h.call("POST", path, body, sessionHeaders(sessionId));

/** As the session: create a Todo, assign it to `assignee` and set it executing. */
async function startAs(sessionId: string, assignee: string, title: string): Promise<string> {
  const created = await post("/api/work-items", { title, autoStart: false }, sessionId);
  expect([created.status, created.body.error]).toEqual([201, undefined]);
  const id = created.body.workItem.id as string;
  expect((await post(`/api/work-items/${id}/assign`, { assignee }, sessionId)).status).toBe(200);
  expect((await post(`/api/work-items/${id}/status`, { status: "executing" }, sessionId)).status).toBe(200);
  return id;
}

describe("a mention of the employee whose busy session started the Todo", () => {
  it("lands in that session when it created the Todo, and spawns no second one", async () => {
    const { open, session } = busyWorker();
    const id = await startAs(session.id, "worker", "started while busy");
    // The precondition: the session stays on its own Todo and is linked to nothing here.
    expect(h.registry.getSession(session.id)?.workItemId).toBe(open.id);
    expect(h.sessionsOf(id, "worker")).toEqual([]);
    expect(listWorkItemRuns(id)).toMatchObject([{ sessionId: session.id, endedAt: null }]);

    const mention = await h.comment(id, "@worker how is it going?");

    expect(mention.id).toBeTruthy();
    expect(h.sessionsOf(id, "worker")).toEqual([]);
    expect(h.deliveriesTo(session.id, "todo-mention")).toHaveLength(1);
    expect(listWorkItemEvents(id).filter((event) => event.kind === "session_linked")).toEqual([]);
  });

  it("lands in that session when somebody else created the Todo", async () => {
    const { open, session } = busyWorker();
    const item = h.store.createWorkItem({ title: "made by the operator", assignee: "worker" });
    expect((await post(`/api/work-items/${item.id}/status`, { status: "executing" }, session.id)).status).toBe(200);
    expect(h.registry.getSession(session.id)?.workItemId).toBe(open.id);
    expect(h.sessionsOf(item.id, "worker")).toEqual([]);

    await h.comment(item.id, "@worker status?");

    expect(h.sessionsOf(item.id, "worker")).toEqual([]);
    expect(h.deliveriesTo(session.id, "todo-mention")).toHaveLength(1);
  });

  it("lands in it again on a second mention, while the session is idle between turns", async () => {
    const { session } = busyWorker();
    const id = await startAs(session.id, "worker", "idle between turns");
    h.registry.updateSession(session.id, { status: "idle" });

    await h.comment(id, "@worker first");
    await h.comment(id, "@worker second");

    expect(h.sessionsOf(id, "worker")).toEqual([]);
    expect(h.deliveriesTo(session.id, "todo-mention")).toHaveLength(2);
  });

  it("leaves a mention of a different employee to a consultation of their own", async () => {
    const { session } = busyWorker();
    const id = await startAs(session.id, "worker", "somebody else is tagged");

    await h.comment(id, "@alpha can you look at this?");

    expect(h.deliveriesTo(session.id, "todo-mention")).toEqual([]);
    expect(h.sessionsOf(id, "alpha")).toHaveLength(1);
    expect(h.sessionsOf(id, "worker")).toEqual([]);
  });

  it("starts a session as before once the Todo has moved on to somebody else", async () => {
    const { session } = busyWorker();
    const item = h.store.createWorkItem({ title: "reassigned after the start", assignee: "worker" });
    expect((await post(`/api/work-items/${item.id}/status`, { status: "executing" }, session.id)).status).toBe(200);
    expect((await h.call("POST", `/api/work-items/${item.id}/assign`, { assignee: "alpha" })).status).toBe(200);

    await h.comment(item.id, "@worker still yours?");

    expect(h.deliveriesTo(session.id, "todo-mention")).toEqual([]);
    expect(h.sessionsOf(item.id, "worker")).toHaveLength(1);
  });
});

describe("a mention when the employee also has a consultation linked to the Todo", () => {
  /** The Todo is mentioned while still in the backlog, which starts a consultation linked to it. */
  async function consultedThenStarted(sessionId: string) {
    const item = h.store.createWorkItem({ title: "consulted, then started", assignee: "worker" });
    await h.comment(item.id, "@worker what do you make of this?");
    const [consult] = h.sessionsOf(item.id, "worker");
    expect(consult).toBeTruthy();
    expect(h.store.getWorkItem(item.id)?.status).toBe("backlog");
    expect((await post(`/api/work-items/${item.id}/status`, { status: "executing" }, sessionId)).status).toBe(200);
    return { id: item.id, consult: consult! };
  }

  it("lands in the session doing the work, not the consultation, and spawns no second one", async () => {
    const { open, session } = busyWorker();
    const { id, consult } = await consultedThenStarted(session.id);
    // The precondition: the consultation is the only session linked here; the worker stays on its own Todo.
    expect(h.registry.getSession(session.id)?.workItemId).toBe(open.id);
    expect(h.sessionsOf(id, "worker").map((s) => s.id)).toEqual([consult.id]);
    const deliveredToConsult = h.deliveriesTo(consult.id, "todo-mention").length;

    await h.comment(id, "@worker how is it going?");

    expect(h.deliveriesTo(session.id, "todo-mention")).toHaveLength(1);
    expect(h.deliveriesTo(consult.id, "todo-mention")).toHaveLength(deliveredToConsult);
    expect(h.sessionsOf(id, "worker").map((s) => s.id)).toEqual([consult.id]);
  });

  it("lands in the employee's session even while a chat that restarted the Todo is running", async () => {
    const { session } = busyWorker();
    const { id, consult } = await consultedThenStarted(session.id);
    h.registry.updateSession(session.id, { status: "idle" });
    // A chat with no employee takes the Todo out of executing and back in, so the newest move is the chat's.
    const chat = h.registry.createSession({ engine: "claude", source: "web", sourceRef: "chat:restart", connector: "web", prompt: "look" });
    h.registry.updateSession(chat.id, { status: "running" });
    expect((await post(`/api/work-items/${id}/comments`, { body: "Checking something first. @operator" }, chat.id)).status).toBe(201);
    expect((await post(`/api/work-items/${id}/status`, { status: "blocked" }, chat.id)).status).toBe(200);
    expect((await post(`/api/work-items/${id}/status`, { status: "executing" }, chat.id)).status).toBe(200);
    expect(listWorkItemRuns(id)).toMatchObject([{ sessionId: session.id, endedAt: null }]);
    const deliveredToConsult = h.deliveriesTo(consult.id, "todo-mention").length;

    await h.comment(id, "@worker how is it going?");

    expect(h.deliveriesTo(session.id, "todo-mention")).toHaveLength(1);
    expect(h.deliveriesTo(consult.id, "todo-mention")).toHaveLength(deliveredToConsult);
  });

  it("still lands in the consultation while nothing is working the Todo", async () => {
    const item = h.store.createWorkItem({ title: "consulted only", assignee: "worker" });
    await h.comment(item.id, "@worker first");
    const [consult] = h.sessionsOf(item.id, "worker");

    await h.comment(item.id, "@worker second");

    expect(h.sessionsOf(item.id, "worker").map((s) => s.id)).toEqual([consult!.id]);
    expect(h.deliveriesTo(consult!.id, "todo-mention")).toHaveLength(1);
  });

  it("keeps a linked session that works the Todo ahead of everything else", async () => {
    const { session } = busyWorker();
    const item = h.store.createWorkItem({ title: "linked worker", assignee: "worker", status: "executing" });
    const linked = h.employeeSession("worker", "linked");
    h.store.linkSession(item.id, linked.id, null, "execute");
    h.registry.updateSession(linked.id, { status: "idle" });
    expect((await post(`/api/work-items/${item.id}/status`, { status: "executing" }, session.id)).status).toBe(200);

    await h.comment(item.id, "@worker hello");

    expect(h.deliveriesTo(linked.id, "todo-mention")).toHaveLength(1);
    expect(h.deliveriesTo(session.id, "todo-mention")).toEqual([]);
  });
});
