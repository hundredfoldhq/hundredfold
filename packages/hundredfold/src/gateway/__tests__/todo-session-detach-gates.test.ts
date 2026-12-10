import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assignAsOperator,
  assignedTodo,
  backgroundActivity,
  call,
  callAs,
  delegate,
  dispatch,
  linkedAttempt,
  registry,
  sessionsOf,
  startDispatchHarness,
  stopDispatchHarness,
  workItems,
} from "./dispatch-assigned-harness.js";

/**
 * The gates of specs/011-todo-session-detach, Part 2: a session detached from a Todo hears nothing
 * from it, writes nothing to it, and a detach never un-spends a Dispatcher. Real routes, real SQLite.
 */

let authority: typeof import("../work-item-authority.js");

beforeAll(async () => {
  await startDispatchHarness();
  authority = await import("../work-item-authority.js");
}, 60_000);
afterAll(stopDispatchHarness);

beforeEach(() => backgroundActivity.clear());

const detachUrl = (todo: string, session: string) => `/api/work-items/${todo}/sessions/${session}/detach`;
const detachOnly = (todo: string, session: string) => call("POST", detachUrl(todo, session), { stop: false });

function eventsOf(todoId: string, kind: string) {
  return workItems.listWorkItemEvents(todoId).filter((event) => event.kind === kind);
}

function dispatcherSession(id: string) {
  return registry.getSession(id)!;
}

describe("A2: a detach does not un-spend the Dispatcher", () => {
  it("keeps D1 spent after its spawned delegate is detached", async () => {
    const item = assignedTodo("Spawned delegate, then detached");
    const dispatcherId = (await dispatch(item.id)).body.sessionId as string;
    const delegated = await delegate(dispatcherId, item.id, "first-worker");
    expect(delegated.status).toBe(201);
    const delegateId = delegated.body.sessionId as string;
    expect(authority.isSpentDispatcher(dispatcherSession(dispatcherId))).toBe(true);

    expect((await detachOnly(item.id, delegateId)).status).toBe(200);

    // The delegate's link, employee-session row and briefs are gone; the history is not.
    expect(registry.getSession(delegateId)?.workItemId).toBeNull();
    expect(authority.isSpentDispatcher(dispatcherSession(dispatcherId))).toBe(true);
    const again = await delegate(dispatcherId, item.id, "second-worker");
    expect(again.status).toBe(403);
    expect(again.body.error).toMatch(/this Dispatcher's hand-off is spent/);
    expect(sessionsOf(item.id, "second-worker")).toHaveLength(0);
  });

  it("keeps D1 spent after a brief it landed in an idle session is detached", async () => {
    const item = assignedTodo("Brief landed in an idle session, then detached");
    const dispatcherId = (await dispatch(item.id)).body.sessionId as string;
    const { transition } = await import("../../work-items/transitions.js");
    transition(item.id, "blocked", `session:${dispatcherId}`, { agent: true, callerSessionId: dispatcherId });
    const idle = linkedAttempt(item.id, "first-worker", "idle", "idle-worker:1");
    transition(item.id, "executing", `session:${dispatcherId}`, { agent: true, callerSessionId: dispatcherId });

    const landed = await delegate(dispatcherId, item.id, "first-worker");
    expect(landed.status).toBe(200);
    expect(landed.body.sessionId).toBe(idle.id);
    expect(authority.isSpentDispatcher(dispatcherSession(dispatcherId))).toBe(true);

    expect((await detachOnly(item.id, idle.id)).status).toBe(200);

    // D2 deleted the brief and employee-session rows with the link; only the landing event is left.
    expect(authority.isSpentDispatcher(dispatcherSession(dispatcherId))).toBe(true);
    const again = await delegate(dispatcherId, item.id, "second-worker");
    expect(again.status).toBe(403);
    expect(again.body.error).toMatch(/this Dispatcher's hand-off is spent/);
    expect(sessionsOf(item.id, "second-worker")).toHaveLength(0);
  });

  it("records a landing in an already-linked session as delegation_landed, and a real link as session_linked only", async () => {
    const linkedItem = assignedTodo("Landing in a linked session");
    const d1 = (await dispatch(linkedItem.id)).body.sessionId as string;
    const linked = linkedAttempt(linkedItem.id, "first-worker", "idle", "landing:linked");
    const linkedEventsBefore = eventsOf(linkedItem.id, "session_linked").length;
    expect((await delegate(d1, linkedItem.id, "first-worker")).status).toBe(200);
    const landed = eventsOf(linkedItem.id, "delegation_landed");
    expect(landed).toHaveLength(1);
    expect(landed[0]).toMatchObject({ actor: `session:${d1}`, detail: { sessionId: linked.id, via: "delegation" } });
    expect(eventsOf(linkedItem.id, "session_linked")).toHaveLength(linkedEventsBefore);

    // A landing that changes the link (a consult session taken on as the executor) is on record as
    // session_linked already: no second event.
    const relinkItem = assignedTodo("Landing in a consult session");
    const d2 = (await dispatch(relinkItem.id)).body.sessionId as string;
    const consult = registry.createSession({ engine: "codex", source: "web", sourceRef: "landing:consult", connector: "web", employee: "first-worker", prompt: "advise" });
    workItems.linkSession(relinkItem.id, consult.id, null, "consult");
    registry.updateSession(consult.id, { status: "idle" });
    const landedIntoConsult = await delegate(d2, relinkItem.id, "first-worker");
    expect(landedIntoConsult.body.sessionId).toBe(consult.id);
    expect(eventsOf(relinkItem.id, "delegation_landed")).toHaveLength(0);
    expect(eventsOf(relinkItem.id, "session_linked").filter((event) => event.actor === `session:${d2}` && event.detail?.via === "delegation")).toHaveLength(1);
    expect(authority.isSpentDispatcher(dispatcherSession(d2))).toBe(true);
  });
});

describe("A2: what does and does not spend the Dispatcher", () => {
  it("leaves D1 un-spent when S is detached and re-attached before any brief has landed", async () => {
    const item = assignedTodo("Detach and re-attach before a hand-off");
    const dispatcherId = (await dispatch(item.id)).body.sessionId as string;
    const idle = linkedAttempt(item.id, "first-worker", "idle", "unspent:1");

    expect((await detachOnly(item.id, idle.id)).status).toBe(200);
    expect((await call("POST", `${detachUrl(item.id, idle.id)}`.replace("/detach", "/reattach"), {})).status).toBe(200);

    expect(eventsOf(item.id, "delegation_landed")).toHaveLength(0);
    expect(authority.isSpentDispatcher(dispatcherSession(dispatcherId))).toBe(false);
    // Nothing was handed off, so D1 can still route: its delegation lands in the re-attached session.
    const landed = await delegate(dispatcherId, item.id, "first-worker");
    expect(landed.status).toBe(200);
    expect(landed.body.sessionId).toBe(idle.id);
    expect(authority.isSpentDispatcher(dispatcherSession(dispatcherId))).toBe(true);
  });

  it("keeps D1 spent when the Todo is reassigned after its hand-off", async () => {
    const item = assignedTodo("Reassigned after the hand-off");
    const dispatcherId = (await dispatch(item.id)).body.sessionId as string;
    expect((await delegate(dispatcherId, item.id, "first-worker")).status).toBe(201);

    expect((await assignAsOperator(item.id, "second-worker")).status).toBe(200);

    expect(authority.isSpentDispatcher(dispatcherSession(dispatcherId))).toBe(true);
    const again = await delegate(dispatcherId, item.id, "second-worker");
    expect(again.status).toBe(403);
    expect(sessionsOf(item.id, "second-worker")).toHaveLength(0);
  });

  it("writes delegation_landed only from a real landing, as the authenticated delegator, whatever the body says", async () => {
    const item = assignedTodo("Spoofed landing");
    const dispatcherId = (await dispatch(item.id)).body.sessionId as string;
    const idle = linkedAttempt(item.id, "first-worker", "idle", "spoof:1");
    const spoof = await callAs(dispatcherId, "POST", "/api/delegations", {
      workItemId: item.id, employee: "first-worker", task: "Carry on.",
      actor: "session:someone-else", kind: "delegation_landed", via: "delegation",
    });
    expect(spoof.status).toBe(200);
    expect(spoof.body.sessionId).toBe(idle.id);

    const landed = eventsOf(item.id, "delegation_landed");
    expect(landed).toHaveLength(1);
    expect(landed[0]).toMatchObject({ actor: `session:${dispatcherId}`, detail: { sessionId: idle.id, via: "delegation" } });

    // Nothing else a caller can do on the Todo writes one.
    const before = eventsOf(item.id, "delegation_landed").length;
    await callAs(idle.id, "POST", `/api/work-items/${item.id}/comments`, { body: "delegation_landed", kind: "delegation_landed" });
    await call("POST", `/api/work-items/${item.id}/comments`, { body: "operator note", kind: "delegation_landed", actor: `session:${dispatcherId}` });
    await call("POST", `/api/work-items/${item.id}/status`, { status: "blocked", kind: "delegation_landed" });
    expect(eventsOf(item.id, "delegation_landed")).toHaveLength(before);
  });

  it("has exactly one writer of the event in the source: the landing helper", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const writers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "__tests__" || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name) && /kind:\s*["']delegation_landed["']/.test(fs.readFileSync(full, "utf8"))) writers.push(path.relative(root, full));
      }
    };
    walk(root);
    expect(writers).toEqual([path.join("gateway", "delegation-handoff.ts")]);
  });
});

describe("T5: a session detached from a Todo (or one above it) does not act on it", () => {
  const executing = (title: string) => workItems.createWorkItem({ title, source: "human", status: "executing", assignee: "first-worker", department: "platform" });

  type Writer = { name: string; run: (caller: string, todoId: string) => Promise<{ status: number; body: any }> };
  const writers: Writer[] = [
    // A move to blocked rests on a tagged blocker comment the mover posted first, so the body is
    // one the route accepts: the only thing that can refuse the detached caller is the gate.
    { name: "status", run: async (caller, todoId) => {
      const blocker = await callAs(caller, "POST", `/api/work-items/${todoId}/comments`, { body: "Waiting on an answer. @operator" });
      expect(blocker.status).toBeLessThan(300);
      return callAs(caller, "POST", `/api/work-items/${todoId}/status`, { status: "blocked" });
    } },
    { name: "assign", run: (caller, todoId) => callAs(caller, "POST", `/api/work-items/${todoId}/assign`, { assignee: "second-worker" }) },
    { name: "dispatch-config", run: (caller, todoId) => callAs(caller, "PUT", `/api/work-items/${todoId}/dispatch-config`, { autoStart: false }) },
    { name: "labels", run: (caller, todoId) => callAs(caller, "PUT", `/api/work-items/${todoId}/labels`, { labels: [] }) },
    { name: "delegations", run: (caller, todoId) => callAs(caller, "POST", "/api/delegations", { workItemId: todoId, employee: "second-worker", task: "Take it from here." }) },
  ];

  it.each(writers)("answers 403 SESSION_DETACHED_FROM_TODO on $name once detached, and works before", async ({ run }) => {
    const item = executing(`T5 writer`);
    const s = linkedAttempt(item.id, "first-worker", "idle", `t5:${Math.random()}`);

    const before = await run(s.id, item.id);
    expect(before.status).toBeLessThan(400);

    // Re-open the Todo for the next write: the assigned and blocked ones above changed it.
    const fresh = executing(`T5 writer, detached`);
    const detached = linkedAttempt(fresh.id, "first-worker", "idle", `t5d:${Math.random()}`);
    expect((await detachOnly(fresh.id, detached.id)).status).toBe(200);

    const refused = await run(detached.id, fresh.id);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "SESSION_DETACHED_FROM_TODO", workItemId: fresh.id });
    expect(workItems.getWorkItem(fresh.id)).toMatchObject({ status: "executing", assignee: "first-worker" });
  });

  it("refuses Dispatch on the Todo and on one below it, and starts nothing", async () => {
    const dispatchUrl = (todoId: string) => `/api/work-items/${todoId}/dispatch`;
    // Before the detach the same session may Dispatch a blocked Todo it is assigned.
    const control = workItems.createWorkItem({ title: "T5 dispatch control", source: "human", status: "blocked", assignee: "first-worker", department: "platform" });
    const attached = linkedAttempt(control.id, "first-worker", "idle", `t5-dispatch-c:${Math.random()}`);
    expect((await callAs(attached.id, "POST", dispatchUrl(control.id), {})).status).toBe(201);

    const parent = workItems.createWorkItem({ title: "T5 dispatch parent", source: "human", status: "blocked", assignee: "first-worker", department: "platform" });
    const s = linkedAttempt(parent.id, "first-worker", "idle", `t5-dispatch:${Math.random()}`);
    const child = workItems.createWorkItem({ title: "T5 dispatch child", source: "human", status: "backlog", assignee: "first-worker", department: "platform", parentId: parent.id });
    expect((await detachOnly(parent.id, s.id)).status).toBe(200);
    const sessionsBefore = registry.listSessionsByWorkItem(parent.id).length + registry.listSessionsByWorkItem(child.id).length;

    for (const todo of [parent, child]) {
      const refused = await callAs(s.id, "POST", dispatchUrl(todo.id), {});
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: "SESSION_DETACHED_FROM_TODO", workItemId: parent.id });
    }
    expect(workItems.getWorkItem(child.id)?.status).toBe("backlog");
    expect(workItems.getWorkItem(parent.id)?.status).toBe("blocked");
    expect(registry.listSessionsByWorkItem(parent.id).length + registry.listSessionsByWorkItem(child.id).length).toBe(sessionsBefore);
    // The operator still may.
    expect((await dispatch(child.id)).status).toBe(201);
  });

  it("refuses placing work under the Todo or one below it: create with a parent, and reparent into or out of the subtree", async () => {
    const parent = executing("T5 tree parent");
    const s = linkedAttempt(parent.id, "first-worker", "idle", `t5-tree:${Math.random()}`);
    const child = workItems.createWorkItem({ title: "T5 tree child", source: "human", status: "executing", assignee: "first-worker", department: "platform", parentId: parent.id });
    const outsider = workItems.createWorkItem({ title: "T5 tree outsider", source: "human", status: "backlog", department: "platform" });
    // Attached, the same session may place a sub-task and move one.
    expect((await callAs(s.id, "POST", "/api/work-items", { title: "T5 attached sub-task", parentId: parent.id })).status).toBe(201);
    expect((await detachOnly(parent.id, s.id)).status).toBe(200);
    const countBefore = workItems.listWorkItems({ parentId: parent.id }).length;

    for (const under of [parent.id, child.id]) {
      const created = await callAs(s.id, "POST", "/api/work-items", { title: "T5 refused sub-task", parentId: under });
      expect(created.status).toBe(403);
      expect(created.body).toMatchObject({ code: "SESSION_DETACHED_FROM_TODO", workItemId: parent.id });
    }
    expect(workItems.listWorkItems({ parentId: parent.id }).length).toBe(countBefore);

    const into = await callAs(s.id, "PUT", `/api/work-items/${outsider.id}/parent`, { parentId: parent.id });
    expect(into.status).toBe(403);
    expect(into.body).toMatchObject({ code: "SESSION_DETACHED_FROM_TODO", workItemId: parent.id });
    expect(workItems.getWorkItem(outsider.id)?.parentId).toBeNull();
    const out = await callAs(s.id, "PUT", `/api/work-items/${child.id}/parent`, { parentId: null });
    expect(out.status).toBe(403);
    expect(workItems.getWorkItem(child.id)?.parentId).toBe(parent.id);
    // A top-level Todo it was never detached from is its own to place.
    const free = await callAs(s.id, "POST", "/api/work-items", { title: "T5 free" });
    expect(free.status).toBe(201);
    // The operator still may.
    expect((await call("PUT", `/api/work-items/${outsider.id}/parent`, { parentId: parent.id })).status).toBe(200);
  });

  it("refuses an edit of the Todo, which could hand it to someone else", async () => {
    const item = executing("T5 edit");
    const s = linkedAttempt(item.id, "first-worker", "idle", `t5-edit:${Math.random()}`);
    const version = workItems.getWorkItem(item.id)!.version;
    await detachOnly(item.id, s.id);

    const refused = await callAs(s.id, "PATCH", `/api/work-items/${item.id}`, { assignee: "second-worker", expectedVersion: workItems.getWorkItem(item.id)!.version });

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "SESSION_DETACHED_FROM_TODO", workItemId: item.id });
    expect(workItems.getWorkItem(item.id)?.assignee).toBe("first-worker");
    expect(version).toBeGreaterThan(0);
  });

  it("refuses a write on a Todo below the one the session detached from, naming the one it detached from", async () => {
    const parent = executing("T5 parent");
    const s = linkedAttempt(parent.id, "first-worker", "idle", `t5-parent:${Math.random()}`);
    const child = workItems.createWorkItem({ title: "T5 child", source: "human", status: "executing", assignee: "first-worker", department: "platform", parentId: parent.id });
    expect((await detachOnly(parent.id, s.id)).status).toBe(200);

    const blocker = await callAs(s.id, "POST", `/api/work-items/${child.id}/comments`, { body: "Waiting on an answer. @operator" });
    expect(blocker.status).toBeLessThan(300);
    const refused = await callAs(s.id, "POST", `/api/work-items/${child.id}/status`, { status: "blocked" });

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "SESSION_DETACHED_FROM_TODO", workItemId: parent.id });
    expect(workItems.getWorkItem(child.id)?.status).toBe("executing");
  });

  it("refuses a detached session's status move before it reads the body for shape", async () => {
    const item = executing("T5 malformed status");
    const s = linkedAttempt(item.id, "first-worker", "idle", `t5-shape:${Math.random()}`);
    expect((await detachOnly(item.id, s.id)).status).toBe(200);

    // Each body below is a 400 for an attached session; for a detached one the gate answers first.
    const bodies = [
      { status: "blocked", note: "a retired note on a block" },
      { status: "blocked", blockKind: "not-a-kind" },
      { status: "executing", cascade: "yes" },
    ];
    for (const body of bodies) {
      const refused = await callAs(s.id, "POST", `/api/work-items/${item.id}/status`, body);
      expect([refused.status, refused.body.code]).toEqual([403, "SESSION_DETACHED_FROM_TODO"]);
    }
    expect(workItems.getWorkItem(item.id)?.status).toBe("executing");

    const attached = executing("T5 malformed status, attached");
    const a = linkedAttempt(attached.id, "first-worker", "idle", `t5-shape-a:${Math.random()}`);
    for (const body of bodies) {
      expect((await callAs(a.id, "POST", `/api/work-items/${attached.id}/status`, body)).status).toBe(400);
    }
  });

  it("leaves comments, the operator and an unrelated Todo alone", async () => {
    const item = executing("T5 allowed");
    const other = executing("T5 other");
    const s = linkedAttempt(item.id, "first-worker", "idle", `t5-allowed:${Math.random()}`);
    expect((await detachOnly(item.id, s.id)).status).toBe(200);

    const comment = await callAs(s.id, "POST", `/api/work-items/${item.id}/comments`, { body: "what I found before I was detached" });
    expect(comment.status).toBeLessThan(300);
    expect((await call("POST", `/api/work-items/${item.id}/status`, { status: "blocked" })).status).toBeLessThan(300);
    const elsewhere = await callAs(s.id, "PUT", `/api/work-items/${other.id}/labels`, { labels: [] });
    expect(elsewhere.status).toBeLessThan(400);
  });

  it("allows the writes again once the operator re-attaches it", async () => {
    const item = executing("T5 reattach");
    const s = linkedAttempt(item.id, "first-worker", "idle", `t5-re:${Math.random()}`);
    await detachOnly(item.id, s.id);
    expect((await callAs(s.id, "PUT", `/api/work-items/${item.id}/labels`, { labels: [] })).status).toBe(403);

    expect((await call("POST", `/api/work-items/${item.id}/sessions/${s.id}/reattach`, {})).status).toBe(200);

    expect((await callAs(s.id, "PUT", `/api/work-items/${item.id}/labels`, { labels: [] })).status).toBeLessThan(400);
  });
});

describe("A4: the structural self-review ban reads detachment rows", () => {
  it("still refuses a detached executor closing its own Todo", async () => {
    const { transition } = await import("../../work-items/transitions.js");
    const item = workItems.createWorkItem({ title: "A4 self review", source: "human", status: "executing", assignee: "first-worker", department: "platform" });
    const s = linkedAttempt(item.id, "first-worker", "idle", `a4:${Math.random()}`);
    transition(item.id, "in_review", `session:${s.id}`, { agent: true, callerSessionId: s.id });
    expect((await detachOnly(item.id, s.id)).status).toBe(200);
    expect(registry.getSession(s.id)?.workItemId ?? null).toBeNull();

    expect(() => transition(item.id, "done", `session:${s.id}`, { agent: true, callerSessionId: s.id }))
      .toThrowError(/self-review/);
    expect(workItems.getWorkItem(item.id)?.status).toBe("in_review");
  });

  it("does not ban a detached reviewer", async () => {
    const { transition } = await import("../../work-items/transitions.js");
    const item = workItems.createWorkItem({ title: "A4 reviewer", source: "human", status: "in_review", assignee: "first-worker", department: "platform" });
    const reviewer = registry.createSession({ engine: "codex", source: "web", sourceRef: `a4r:${Math.random()}`, connector: "web", employee: "second-worker", prompt: "review" });
    workItems.linkSession(item.id, reviewer.id, null, "review");
    registry.updateSession(reviewer.id, { status: "idle" });
    expect((await detachOnly(item.id, reviewer.id)).status).toBe(200);

    expect(() => transition(item.id, "done", `session:${reviewer.id}`, { agent: true, callerSessionId: reviewer.id })).not.toThrowError(/self-review/);
  });
});
