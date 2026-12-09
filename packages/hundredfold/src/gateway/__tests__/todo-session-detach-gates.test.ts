import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  assignedTodo,
  backgroundActivity,
  call,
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
