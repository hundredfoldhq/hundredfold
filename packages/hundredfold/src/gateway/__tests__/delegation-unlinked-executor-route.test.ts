import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimWorkItem, releaseWorkItemClaimForSession } from "../../work-items/claims.js";
import { closeWorkItemRun, listWorkItemRuns, openWorkItemRun } from "../../work-items/runs.js";
import { todoDispatcherSessionKey } from "../work-item-authority.js";
import { markSessionStopped } from "../../sessions/stopped-marker.js";
import {
  assignedTodo,
  callAs,
  delegate,
  delegateAsOperator,
  employeeSession,
  linkedAttempt,
  registry,
  sessionsOf,
  startDispatchHarness,
  stopDispatchHarness,
  workItems,
} from "./dispatch-assigned-harness.js";

/**
 * Delegating onto an executing Todo the delegate is already working from
 * another Todo.
 *
 * A session carries one Todo link, so a session busy on Todo P that creates Todo
 * T and sets it executing is linked to T by nothing. A delegation of T to that
 * employee used to see no live session and spawn a second one beside it. It now
 * refuses, naming the session that is doing the work.
 */

beforeAll(startDispatchHarness);
afterAll(stopDispatchHarness);

/** A running session of `employee` linked to an open Todo P. */
function busyOnAnotherTodo(employee: string, ref: string) {
  const session = employeeSession(employee, ref);
  const parent = workItems.createWorkItem({ title: `Busy ${ref}`, source: "human", status: "executing", assignee: employee, department: "platform" });
  workItems.linkSession(parent.id, session.id);
  registry.updateSession(session.id, { status: "running" });
  return session;
}

/** The session creates T, assigns it to its own employee and starts it, through the routes. */
async function startsOwnTodo(session: { id: string }, employee: string): Promise<string> {
  const created = await callAs(session.id, "POST", "/api/work-items", { title: "Started from a busy session", autoStart: false });
  const id = created.body.workItem.id as string;
  expect((await callAs(session.id, "POST", `/api/work-items/${id}/assign`, { assignee: employee })).status).toBe(200);
  expect((await callAs(session.id, "POST", `/api/work-items/${id}/status`, { status: "executing" })).status).toBe(200);
  return id;
}

describe("delegation onto an executing Todo its assignee works from another Todo", () => {
  it("refuses an operator delegation without spawning a second session, naming the working session", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-operator");
    const id = await startsOwnTodo(session, "first-worker");
    expect(registry.getSession(session.id)?.workItemId).not.toBe(id);
    const sessionsBefore = registry.countSessions();

    const response = await delegateAsOperator(id, "first-worker");

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: id, sessionId: session.id });
    expect(response.body.error).toContain(session.id);
    expect(registry.countSessions()).toBe(sessionsBefore);
    expect(sessionsOf(id, "first-worker")).toHaveLength(0);
  });

  it("refuses the Dispatcher's hand-off when the assignee started the Todo just before the Dispatcher linked", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-race");
    const item = assignedTodo("Started as the Dispatcher starts");
    expect((await callAs(session.id, "POST", `/api/work-items/${item.id}/status`, { status: "executing" })).status).toBe(200);
    // The Dispatcher's start, as `startTodoDispatcher` leaves it: a linked session holding the dispatch claim.
    const sessionKey = todoDispatcherSessionKey(item.id);
    const dispatcher = registry.createSession({ engine: "codex", source: "web", sourceRef: sessionKey, sessionKey, employee: "todo-dispatcher", connector: "web" });
    workItems.linkSession(item.id, dispatcher.id);
    registry.updateSession(dispatcher.id, { status: "running" });
    claimWorkItem({ workItemId: item.id, owner: `dispatch:${crypto.randomUUID()}`, sessionId: dispatcher.id });
    expect(registry.getSession(session.id)?.workItemId).not.toBe(item.id);
    const sessionsBefore = registry.countSessions();

    const response = await delegate(dispatcher.id, item.id, "first-worker");

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: item.id, sessionId: session.id });
    expect(registry.countSessions()).toBe(sessionsBefore);
    expect(sessionsOf(item.id, "first-worker")).toHaveLength(0);
  });

  it("refuses a fresh-session delegation too, and leaves the busy session running", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-fresh");
    const id = await startsOwnTodo(session, "first-worker");
    const sessionsBefore = registry.countSessions();

    const response = await delegateAsOperator(id, "first-worker", { freshSession: true });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ sessionId: session.id });
    expect(registry.countSessions()).toBe(sessionsBefore);
    expect(registry.getSession(session.id)?.status).toBe("running");
  });

  it("refuses on the status move alone for a Todo started before runs were kept for such starts", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-event");
    const id = await startsOwnTodo(session, "first-worker");
    for (const run of listWorkItemRuns(id)) closeWorkItemRun(run.id, { outcome: "completed" });

    const response = await delegateAsOperator(id, "first-worker");

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ sessionId: session.id });
  });

  it("refuses on an open run alone", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-run");
    const item = workItems.createWorkItem({ title: "Run only", source: "human", status: "executing", assignee: "first-worker", department: "platform" });
    openWorkItemRun({ workItemId: item.id, sessionId: session.id });

    const response = await delegateAsOperator(item.id, "first-worker");

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ sessionId: session.id });
  });

  it("spawns the delegate when the session that started the Todo has stopped, failed or been archived", async () => {
    for (const variant of ["error", "archived", "stopped"] as const) {
      const session = busyOnAnotherTodo("first-worker", `worker:deleg-gone-${variant}`);
      const id = await startsOwnTodo(session, "first-worker");
      if (variant === "error") registry.updateSession(session.id, { status: "error" });
      else if (variant === "archived") registry.updateSession(session.id, { status: "idle", archivedAt: new Date().toISOString() });
      else { registry.updateSession(session.id, { status: "idle" }); markSessionStopped(session.id); }

      const response = await delegateAsOperator(id, "first-worker");

      expect(response.status, variant).toBe(201);
      expect(sessionsOf(id, "first-worker"), variant).toHaveLength(1);
    }
  });

  it("says the session is idle, and still refuses, when it is between turns", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-idle");
    const id = await startsOwnTodo(session, "first-worker");
    registry.updateSession(session.id, { status: "idle" });
    const sessionsBefore = registry.countSessions();

    for (const extra of [{}, { freshSession: true }]) {
      const response = await delegateAsOperator(id, "first-worker", extra);

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: id, sessionId: session.id });
      expect(response.body.error).toMatch(/idle between turns/);
      expect(response.body.error).not.toMatch(/busy on another/);
    }
    expect(registry.countSessions()).toBe(sessionsBefore);
  });

  it("delegates the Todo back to the starter once it has been handed to somebody else", async () => {
    for (const extra of [{}, { freshSession: true }]) {
      const session = busyOnAnotherTodo("first-worker", `worker:deleg-back-${Object.keys(extra).length}`);
      const id = await startsOwnTodo(session, "first-worker");
      const handed = await delegateAsOperator(id, "second-worker");
      expect(handed.status).toBe(201);
      expect(workItems.getWorkItem(id)?.assignee).toBe("second-worker");
      // The new assignee has finished its turn and let go of the Todo, so only the starter's old trace is left.
      registry.updateSession(handed.body.sessionId, { status: "idle" });
      releaseWorkItemClaimForSession(handed.body.sessionId);

      const back = await delegateAsOperator(id, "first-worker", extra);

      expect(back.status, JSON.stringify([extra, back.body])).toBe(201);
      expect(workItems.getWorkItem(id)?.assignee).toBe("first-worker");
      expect(sessionsOf(id, "first-worker")).toHaveLength(1);
    }
  });

  it("does not hold back a delegation to somebody else, nor onto a Todo that is not executing", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-other");
    const id = await startsOwnTodo(session, "first-worker");
    const otherEmployee = await delegateAsOperator(id, "second-worker");
    expect(otherEmployee.status).toBe(201);

    const backlog = workItems.createWorkItem({ title: "Not started", source: "human", status: "backlog", assignee: "first-worker", department: "platform" });
    openWorkItemRun({ workItemId: backlog.id, sessionId: session.id });
    const fresh = await delegateAsOperator(backlog.id, "first-worker");
    expect(fresh.status).toBe(201);
  });
});

describe("delegation onto an executing Todo whose delegate also has a consultation linked to it", () => {
  /** A consultation of `employee` linked to the Todo, as a mention of them starts one. */
  function consultation(workItemId: string, employee: string, ref: string, status: "running" | "idle" = "idle") {
    const session = employeeSession(employee, ref);
    workItems.linkSession(workItemId, session.id, null, "consult");
    registry.updateSession(session.id, { status });
    return session;
  }

  it("refuses naming the working session instead of landing the brief in the consultation", async () => {
    for (const extra of [{}, { freshSession: true }]) {
      const session = busyOnAnotherTodo("first-worker", `worker:deleg-consult-${Object.keys(extra).length}`);
      const id = await startsOwnTodo(session, "first-worker");
      const consult = consultation(id, "first-worker", `consult:deleg-${Object.keys(extra).length}`);
      const sessionsBefore = registry.countSessions();

      const response = await delegateAsOperator(id, "first-worker", extra);

      expect(response.status, JSON.stringify(response.body)).toBe(409);
      expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: id, sessionId: session.id });
      expect(response.body.error).toContain(session.id);
      expect(registry.countSessions()).toBe(sessionsBefore);
      expect(registry.getSession(consult.id)?.status).toBe("idle");
      expect(workItems.getWorkItem(id)?.status).toBe("executing");
    }
  });

  it("refuses the same way when the consultation is busy", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-consult-busy");
    const id = await startsOwnTodo(session, "first-worker");
    consultation(id, "first-worker", "consult:deleg-busy", "running");

    const response = await delegateAsOperator(id, "first-worker");

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", sessionId: session.id });
  });

  it("lands the brief in the consultation once the working session has stopped", async () => {
    const session = busyOnAnotherTodo("first-worker", "worker:deleg-consult-gone");
    const id = await startsOwnTodo(session, "first-worker");
    const consult = consultation(id, "first-worker", "consult:deleg-gone");
    registry.updateSession(session.id, { status: "error" });

    const response = await delegateAsOperator(id, "first-worker");

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({ reused: true, sessionId: consult.id });
  });

  it("keeps a linked session that works the Todo ahead of the unlinked executor", async () => {
    const busy = busyOnAnotherTodo("first-worker", "worker:deleg-linked-first");
    const item = workItems.createWorkItem({ title: "Linked and unlinked", source: "human", status: "executing", assignee: "first-worker", department: "platform" });
    openWorkItemRun({ workItemId: item.id, sessionId: busy.id });
    const linked = linkedAttempt(item.id, "first-worker", "idle", "worker:deleg-linked-first-attempt");

    const response = await delegateAsOperator(item.id, "first-worker");

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({ reused: true, sessionId: linked.id });
  });

  it("lands the brief in the consultation when no session is working the Todo beside it", async () => {
    // A consultation of the delegate with no working session beside it keeps its old behaviour.
    const id = assignedTodo("Consult only").id;
    const consult = consultation(id, "first-worker", "consult:deleg-only");

    const response = await delegateAsOperator(id, "first-worker");

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({ reused: true, sessionId: consult.id });
  });
});
