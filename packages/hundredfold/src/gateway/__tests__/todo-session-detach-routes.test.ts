import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assignedTodo,
  backgroundActivity,
  call,
  callAs,
  delegate,
  delegateAsOperator,
  dispatch,
  employeeSession,
  linkedAttempt,
  registry,
  sessionsOf,
  startDispatchHarness,
  stopDispatchHarness,
  workItems,
} from "./dispatch-assigned-harness.js";

// A passthrough spy: the ordering and failure tests watch what the real stop is called with, and when.
vi.mock("../session-stop.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../session-stop.js")>();
  return { ...actual, stopSession: vi.fn(actual.stopSession) };
});

/**
 * `POST /api/work-items/:id/sessions/:sessionId/detach` and `/reattach`, and what they do to
 * Dispatch (specs/011-todo-session-detach/contracts/http.md). Real routes, real SQLite.
 */

let detachments: typeof import("../../work-items/todo-detachments.js");
let stopModule: typeof import("../session-stop.js");
let stoppedMarker: typeof import("../../sessions/stopped-marker.js");

beforeAll(async () => {
  await startDispatchHarness();
  detachments = await import("../../work-items/todo-detachments.js");
  stopModule = await import("../session-stop.js");
  stoppedMarker = await import("../../sessions/stopped-marker.js");
}, 60_000);
afterAll(stopDispatchHarness);

beforeEach(() => {
  backgroundActivity.clear();
  vi.mocked(stopModule.stopSession).mockClear();
});

const detachUrl = (todo: string, session: string) => `/api/work-items/${todo}/sessions/${session}/detach`;
const reattachUrl = (todo: string, session: string) => `/api/work-items/${todo}/sessions/${session}/reattach`;
const operator = (url: string, body: unknown = {}) => call("POST", url, body);

function executingTodo(title: string, assignee = "first-worker") {
  return workItems.createWorkItem({ title, source: "human", status: "executing", assignee, department: "platform" });
}

/** An executing Todo with the assignee's idle session linked to it, as the reproduction has it. */
function heldTodo(title: string) {
  const item = executingTodo(title);
  const session = linkedAttempt(item.id, "first-worker", "idle", `held:${title}`);
  return { item, session };
}

describe("authority", () => {
  it("refuses a session caller, a detached session re-attaching itself included, and writes nothing", async () => {
    const { item, session } = heldTodo("authority");
    const other = employeeSession("second-worker", "authority:other");

    for (const caller of [session.id, other.id]) {
      const response = await callAs(caller, "POST", detachUrl(item.id, session.id), { stop: false });
      expect(response.status).toBe(403);
    }
    expect(registry.getSession(session.id)?.workItemId).toBe(item.id);

    expect((await operator(detachUrl(item.id, session.id), { stop: false })).status).toBe(200);
    const self = await callAs(session.id, "POST", reattachUrl(item.id, session.id));
    expect(self.status).toBe(403);
    expect(detachments.isDetachedFromTodo(session.id, item.id)).toBe(true);

    // An unknown Todo is a 404 for a session too, so a refusal never tells a scoped caller which ids exist.
    expect((await callAs(session.id, "POST", detachUrl("ZZZ-9999", session.id), {})).status).toBe(404);
  });
});

describe("POST .../detach", () => {
  it("400s a malformed Todo id and a stop that is not a boolean, and 404s an unknown Todo or session", async () => {
    const { item, session } = heldTodo("bad requests");
    expect((await operator(detachUrl("not-a-todo", session.id))).status).toBe(400);
    const notBoolean = await operator(detachUrl(item.id, session.id), { stop: "yes" });
    expect(notBoolean.status).toBe(400);
    expect(notBoolean.body.error).toMatch(/stop must be a boolean/);
    expect((await operator(detachUrl("ZZZ-9999", session.id))).status).toBe(404);
    expect((await operator(detachUrl(item.id, "no-such-session"))).status).toBe(404);
    expect(registry.getSession(session.id)?.workItemId).toBe(item.id);
  });

  it("detaches an idle session with no stop choice needed and answers per the contract", async () => {
    const { item, session } = heldTodo("idle detach");

    const response = await operator(detachUrl(item.id, session.id));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      workItemId: item.id, sessionId: session.id, detached: true, alreadyDetached: false,
      stopRequested: false, stopped: false, withdrawnQueueItems: 0,
    });
    expect(registry.getSession(session.id)?.workItemId ?? null).toBeNull();
    expect(workItems.getWorkItem(item.id)?.status).toBe("executing");
    expect(stopModule.stopSession).not.toHaveBeenCalled();
  });

  it("answers a repeat as already detached, before the root check", async () => {
    const { item, session } = heldTodo("twice");
    await operator(detachUrl(item.id, session.id));

    const again = await operator(detachUrl(item.id, session.id), { stop: true });

    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      workItemId: item.id, sessionId: session.id, detached: true, alreadyDetached: true,
      stopRequested: false, stopped: false, withdrawnQueueItems: 0,
    });
    expect(stopModule.stopSession).not.toHaveBeenCalled();
  });

  it("409s NOT_A_ROOT for a session linked to another Todo or to none", async () => {
    const { item } = heldTodo("not a root");
    const elsewhere = executingTodo("elsewhere");
    const other = linkedAttempt(elsewhere.id, "second-worker", "idle", "not-a-root:other");
    const free = employeeSession("second-worker", "not-a-root:free");

    for (const id of [other.id, free.id]) {
      const response = await operator(detachUrl(item.id, id));
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: "NOT_A_ROOT" });
    }
    expect(registry.getSession(other.id)?.workItemId).toBe(elsewhere.id);
  });

  describe("the stop choice", () => {
    it("is required for a running session: 409 STOP_CHOICE_REQUIRED, and nothing changed", async () => {
      const { item, session } = heldTodo("running");
      registry.updateSession(session.id, { status: "running" });

      const response = await operator(detachUrl(item.id, session.id));

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: "STOP_CHOICE_REQUIRED", sessionId: session.id, status: "running" });
      expect(registry.getSession(session.id)?.workItemId).toBe(item.id);
    });

    it("is required for a waiting session", async () => {
      const { item, session } = heldTodo("waiting");
      registry.updateSession(session.id, { status: "waiting" });
      const response = await operator(detachUrl(item.id, session.id));
      expect(response.body).toMatchObject({ code: "STOP_CHOICE_REQUIRED", status: "waiting" });
    });

    it("is required for an idle session with background work still running, judged on its effective status", async () => {
      const { item, session } = heldTodo("background");
      backgroundActivity.set(session.id, { activeStreams: 0, backgroundAgents: 1, lastActivityAt: Date.now() });

      const response = await operator(detachUrl(item.id, session.id));

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: "STOP_CHOICE_REQUIRED", status: "running" });
    });

    it("is required for an interrupted session whose restart resume is pending, and not for a settled interruption", async () => {
      const { item, session } = heldTodo("interrupted");
      const { RESTART_RESUME_META_KEY } = await import("../../sessions/registry.js");
      registry.updateSession(session.id, {
        status: "interrupted", attemptOutcome: "interrupted", transportMeta: { [RESTART_RESUME_META_KEY]: new Date().toISOString() },
      });
      const pending = await operator(detachUrl(item.id, session.id));
      expect(pending.status).toBe(409);
      expect(pending.body).toMatchObject({ code: "STOP_CHOICE_REQUIRED", status: "interrupted" });

      registry.updateSession(session.id, { transportMeta: {} });
      expect((await operator(detachUrl(item.id, session.id))).status).toBe(200);
    });

    it("stop: true detaches first, then stops, records the outcome, and leaves the Todo executing", async () => {
      const { item, session } = heldTodo("stop and detach");
      registry.updateSession(session.id, { status: "running" });
      const atStop: Array<{ linked: string | null; detached: boolean }> = [];
      const actual = await vi.importActual<typeof import("../session-stop.js")>("../session-stop.js");
      vi.mocked(stopModule.stopSession).mockImplementationOnce((context, stopped, effective) => {
        atStop.push({ linked: registry.getSession(session.id)?.workItemId ?? null, detached: detachments.isDetachedFromTodo(session.id, item.id) });
        return actual.stopSession(context, stopped, effective);
      });

      const response = await operator(detachUrl(item.id, session.id), { stop: true });

      expect(atStop).toEqual([{ linked: null, detached: true }]);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ detached: true, alreadyDetached: false, stopRequested: true, stopped: true });
      expect(detachments.openTodoDetachment(item.id, session.id)).toMatchObject({ stopRequested: true, stopped: true });
      const event = workItems.listWorkItemEvents(item.id).find((entry) => entry.kind === "session_detached");
      expect(event?.detail).toMatchObject({ stopRequested: true, stopped: true });
      expect(workItems.getWorkItem(item.id)?.status).toBe("executing");
    });

    it("stop: true really stops the session (the stop mark is set) and the Todo stays executing, not blocked", async () => {
      const { item, session } = heldTodo("real stop");
      registry.updateSession(session.id, { status: "running" });

      const response = await operator(detachUrl(item.id, session.id), { stop: true });

      expect(response.body).toMatchObject({ stopped: true });
      expect(stoppedMarker.isStoppedByUser(registry.getSession(session.id)!)).toBe(true);
      const { reconcileWorkItem } = await import("../../work-items/reconcile.js");
      reconcileWorkItem(item.id);
      expect(workItems.getWorkItem(item.id)?.status).toBe("executing");
    });

    it("a failed stop is reported and the detach stands", async () => {
      const { item, session } = heldTodo("failed stop");
      registry.updateSession(session.id, { status: "running" });
      vi.mocked(stopModule.stopSession).mockImplementationOnce(() => { throw new Error("the engine would not stop"); });

      const response = await operator(detachUrl(item.id, session.id), { stop: true });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ detached: true, stopRequested: true, stopped: false, stopError: "the engine would not stop" });
      expect(detachments.openTodoDetachment(item.id, session.id)).toMatchObject({ stopRequested: true, stopped: false });
    });

    it("stop: false detaches and leaves the session running", async () => {
      const { item, session } = heldTodo("detach only");
      registry.updateSession(session.id, { status: "running" });

      const response = await operator(detachUrl(item.id, session.id), { stop: false });

      expect(response.body).toMatchObject({ detached: true, stopRequested: false, stopped: false });
      expect(stopModule.stopSession).not.toHaveBeenCalled();
      expect(registry.getSession(session.id)?.status).toBe("running");
    });
  });
});

describe("POST .../reattach", () => {
  it("restores the session, takes the employee's session, and says so", async () => {
    const { item, session } = heldTodo("reattach");
    await operator(detachUrl(item.id, session.id));

    const response = await operator(reattachUrl(item.id, session.id));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ workItemId: item.id, sessionId: session.id, reattached: true, alreadyAttached: false, employeeSession: true });
    expect(registry.getSession(session.id)?.workItemId).toBe(item.id);
  });

  it("answers already attached on a repeat, NOT_DETACHED for a session never detached, 404 for unknown ids", async () => {
    const { item, session } = heldTodo("reattach twice");
    const never = await operator(reattachUrl(item.id, session.id));
    expect(never.status).toBe(409);
    expect(never.body).toMatchObject({ code: "NOT_DETACHED" });

    await operator(detachUrl(item.id, session.id));
    await operator(reattachUrl(item.id, session.id));
    const again = await operator(reattachUrl(item.id, session.id));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ reattached: true, alreadyAttached: true });

    expect((await operator(reattachUrl("ZZZ-9999", session.id))).status).toBe(404);
    expect((await operator(reattachUrl(item.id, "no-such-session"))).status).toBe(404);
    expect((await operator(reattachUrl("nope", session.id))).status).toBe(400);
  });

  it("409s REATTACH_CONFLICT naming the live session of the same employee, and succeeds once that one is detached", async () => {
    const { item, session } = heldTodo("conflict");
    await operator(detachUrl(item.id, session.id));
    const s2 = linkedAttempt(item.id, "first-worker", "idle", "conflict:s2");

    const refused = await operator(reattachUrl(item.id, session.id));

    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "REATTACH_CONFLICT", sessionId: s2.id });
    await operator(detachUrl(item.id, s2.id));
    expect((await operator(reattachUrl(item.id, session.id))).status).toBe(200);
  });

  it("409s SESSION_LINKED_ELSEWHERE for a session that carries another Todo now", async () => {
    const { item, session } = heldTodo("elsewhere");
    await operator(detachUrl(item.id, session.id));
    const next = executingTodo("the next one", "second-worker");
    workItems.linkSession(next.id, session.id);

    const response = await operator(reattachUrl(item.id, session.id));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "SESSION_LINKED_ELSEWHERE", workItemId: next.id });
  });
});

describe("Dispatch after a detach", () => {
  // The reproduction: an executing Todo, the assignee's session S idle, Dispatch answers 409 and the page offers it.
  it("refuses while the assignee's session is idle, not stopped, and starts once the operator detaches it", async () => {
    const { item, session } = heldTodo("fresh run");
    expect((await dispatch(item.id)).status).toBe(409);

    await operator(detachUrl(item.id, session.id));
    const started = await dispatch(item.id);

    expect(started.status).toBe(201);
    expect(registry.getSession(started.body.sessionId)?.employee).toBe("todo-dispatcher");
    expect(registry.getSession(session.id)?.workItemId ?? null).toBeNull();
  });

  // FR-010: a session stopped on purpose takes no message, so it does not hold the Todo.
  it("starts a Dispatcher when the assignee's idle session was stopped on purpose", async () => {
    const { item, session } = heldTodo("stopped holder");
    stoppedMarker.markSessionStopped(session.id);

    const response = await dispatch(item.id);

    expect(response.status).toBe(201);
  });

  // Gate T1: the detached session made the move to executing, and is its employee's: it is not an unlinked executor either.
  it("starts a Dispatcher once the session that last moved the Todo to executing is detached", async () => {
    const item = assignedTodo("moved by S");
    const session = linkedAttempt(item.id, "first-worker", "idle", "moved-by-s");
    const { transition } = await import("../../work-items/transitions.js");
    transition(item.id, "executing", `session:${session.id}`, { manual: true, agent: true, callerSessionId: session.id });
    expect((await dispatch(item.id)).status).toBe(409);

    await operator(detachUrl(item.id, session.id));

    expect((await dispatch(item.id)).status).toBe(201);
  });

  it("delegating to the same employee after a detach starts a new session and never lands in the detached one", async () => {
    const { item, session } = heldTodo("delegate after detach");
    const first = await dispatch(item.id);
    expect(first.status).toBe(409); // S still holds it
    await operator(detachUrl(item.id, session.id));
    const started = await dispatch(item.id);
    expect(started.status).toBe(201);

    const delegated = await delegate(started.body.sessionId, item.id, "first-worker");

    expect(delegated.status).toBe(201);
    expect(delegated.body.sessionId).not.toBe(session.id);
    expect(delegated.body.reused).not.toBe(true);
    expect(sessionsOf(item.id, "first-worker").map((entry) => entry.id)).toEqual([delegated.body.sessionId]);
  });
});

describe("GET /api/work-items/:id/sessions?tree=1", () => {
  const tree = async (todoId: string) => (await call("GET", `/api/work-items/${todoId}/sessions?tree=1`)).body;
  const ids = (nodes: Array<{ id: string; children: unknown[] }>): string[] =>
    nodes.flatMap((node) => [node.id, ...ids(node.children as Array<{ id: string; children: unknown[] }>)]);

  it("moves a detached session and its subtree out of the live tree into `detached`, with when and by whom", async () => {
    const { item, session } = heldTodo("tree");
    const c1 = registry.createSession({ engine: "codex", source: "web", sourceRef: "tree:c1", connector: "web", parentSessionId: session.id });
    const c2 = registry.createSession({ engine: "codex", source: "web", sourceRef: "tree:c2", connector: "web", parentSessionId: session.id });
    const c3 = registry.createSession({ engine: "codex", source: "web", sourceRef: "tree:c3", connector: "web", parentSessionId: c2.id });
    const before = await tree(item.id);
    expect(ids(before.roots)).toEqual(expect.arrayContaining([session.id, c1.id, c2.id, c3.id]));
    expect(before.detached).toEqual([]);

    await operator(detachUrl(item.id, session.id));
    const after = await tree(item.id);

    expect(ids(after.roots)).toEqual([]);
    expect(after.totals).toEqual({ nodes: 0, live: 0 });
    expect(after.detached).toHaveLength(1);
    expect(after.detached[0].node).toMatchObject({ id: session.id, role: "execute", isRootLink: false, workItemId: null });
    expect(ids(after.detached[0].node.children)).toEqual(expect.arrayContaining([c1.id, c2.id, c3.id]));
    expect(after.detached[0].detachment).toMatchObject({ createdBy: "operator", stopped: false, role: "execute" });
    expect(typeof after.detached[0].detachment.createdAt).toBe("string");
    expect(Object.keys(after.directory)).toEqual(expect.arrayContaining([session.id, c1.id, c3.id]));
  });

  it("prunes a detached session from under a live Dispatcher, and nothing appears twice", async () => {
    const item = assignedTodo("under the dispatcher");
    const dispatched = await dispatch(item.id);
    const dispatcherId = dispatched.body.sessionId as string;
    const delegated = await delegate(dispatcherId, item.id, "first-worker");
    const workerId = delegated.body.sessionId as string;
    expect(registry.getSession(workerId)?.parentSessionId).toBe(dispatcherId);
    const helper = registry.createSession({ engine: "codex", source: "web", sourceRef: "dispatcher:helper", connector: "web", parentSessionId: workerId });
    registry.updateSession(workerId, { status: "idle" });
    registry.updateSession(dispatcherId, { status: "running" });

    await operator(detachUrl(item.id, workerId));
    const after = await tree(item.id);

    const live = ids(after.roots);
    expect(live).toContain(dispatcherId);
    expect(live).not.toContain(workerId);
    expect(live).not.toContain(helper.id);
    const detachedIds = ids(after.detached.map((entry: { node: { id: string; children: unknown[] } }) => entry.node));
    expect(detachedIds).toEqual(expect.arrayContaining([workerId, helper.id]));
    expect(new Set([...live, ...detachedIds]).size).toBe(live.length + detachedIds.length);
    expect(after.totals.nodes).toBe(live.length);
  });

  it("a detached session's child that is linked to the Todo itself stays live and is not listed twice", async () => {
    const { item, session } = heldTodo("linked child");
    const child = registry.createSession({ engine: "codex", source: "web", sourceRef: "linked-child", connector: "web", employee: "second-worker", parentSessionId: session.id });
    workItems.linkSession(item.id, child.id, null, "consult");

    await operator(detachUrl(item.id, session.id));
    const after = await tree(item.id);

    expect(ids(after.roots)).toEqual([child.id]);
    expect(ids(after.detached.map((entry: { node: { id: string; children: unknown[] } }) => entry.node))).toEqual([session.id]);
  });

  it("returns to the live tree on re-attach", async () => {
    const { item, session } = heldTodo("back in the tree");
    await operator(detachUrl(item.id, session.id));
    await operator(reattachUrl(item.id, session.id));
    const after = await tree(item.id);
    expect(ids(after.roots)).toEqual([session.id]);
    expect(after.detached).toEqual([]);
  });

  // `dispatch` must agree with a real Dispatch call in every state of the spec's reproduction table, and the other refusals.
  describe("dispatch agrees with a real Dispatch call", () => {
    async function agrees(todoId: string, expected: { allowed: boolean; code?: string }) {
      const read = (await tree(todoId)).dispatch;
      const response = await dispatch(todoId);
      expect(read.allowed, JSON.stringify(read)).toBe(expected.allowed);
      expect(response.status < 300, `${response.status} ${JSON.stringify(response.body)}`).toBe(expected.allowed);
      if (!expected.allowed) {
        expect(read.code).toBe(expected.code);
        expect(response.body.code).toBe(expected.code);
        expect(read.sessionId).toBe(response.body.sessionId);
        expect(read.reason).toBe(response.body.error);
      }
    }

    it("idle holder: refused, naming the session", async () => {
      const { item, session } = heldTodo("agree idle");
      await agrees(item.id, { allowed: false, code: "TODO_ALREADY_EXECUTING" });
      expect((await tree(item.id)).dispatch.sessionId).toBe(session.id);
    });

    it("claim held by a Dispatcher: allowed, and Dispatch answers with it", async () => {
      const item = executingTodo("agree dispatcher claim");
      const first = await dispatch(item.id);
      expect(first.status).toBe(201);
      const read = (await tree(item.id)).dispatch;
      expect(read.allowed, JSON.stringify(read)).toBe(true);
      const second = await dispatch(item.id);
      expect(second.status).toBe(200);
      expect(second.body.sessionId).toBe(first.body.sessionId);
    });

    it("running holder: refused", async () => {
      const item = executingTodo("agree running");
      linkedAttempt(item.id, "first-worker", "running", "agree:running");
      await agrees(item.id, { allowed: false, code: "TODO_ALREADY_EXECUTING" });
    });

    it("stopped holder: allowed", async () => {
      const { item, session } = heldTodo("agree stopped");
      stoppedMarker.markSessionStopped(session.id);
      await agrees(item.id, { allowed: true });
    });

    it("errored holder and reassigned Todo: allowed", async () => {
      const errored = executingTodo("agree error");
      linkedAttempt(errored.id, "first-worker", "error", "agree:error");
      await agrees(errored.id, { allowed: true });

      const reassigned = executingTodo("agree reassigned", "second-worker");
      linkedAttempt(reassigned.id, "first-worker", "idle", "agree:reassigned");
      await agrees(reassigned.id, { allowed: true });
    });

    it("detached holder: allowed", async () => {
      const { item, session } = heldTodo("agree detached");
      await operator(detachUrl(item.id, session.id));
      await agrees(item.id, { allowed: true });
    });

    it("a done Todo: refused as not dispatchable, with the code Dispatch answers", async () => {
      const item = assignedTodo("agree done");
      workItems.updateWorkItem(item.id, {}, "operator");
      const { transition } = await import("../../work-items/transitions.js");
      transition(item.id, "cancelled", "operator", { manual: true, human: true });
      await agrees(item.id, { allowed: false, code: "TODO_NOT_DISPATCHABLE" });
    });

    it("a start date still ahead: refused with the start-date code", async () => {
      const item = assignedTodo("agree start date");
      workItems.updateWorkItemConditional(item.id, { startAt: new Date(Date.now() + 86_400_000).toISOString() }, { expectedVersion: item.version, actor: "operator" });
      await agrees(item.id, { allowed: false, code: "TODO_START_DATE_AHEAD" });
    });

    it("a live claim held by another session: refused, naming it; a lapsed claim does not hold", async () => {
      const item = assignedTodo("agree claim");
      const holder = employeeSession("second-worker", "agree:claim-holder");
      registry.updateSession(holder.id, { status: "running" });
      const { claimWorkItem, releaseWorkItemClaimForSession } = await import("../../work-items/claims.js");
      expect(claimWorkItem({ workItemId: item.id, owner: "delegation:test", sessionId: holder.id }).state).toBe("acquired");
      await agrees(item.id, { allowed: false, code: "TODO_ALREADY_EXECUTING" });
      releaseWorkItemClaimForSession(holder.id);
    });

    it("nothing in the way: allowed", async () => {
      const item = assignedTodo("agree free");
      await agrees(item.id, { allowed: true });
    });
  });
});

describe("the session payload", () => {
  it("carries todoDetachment for the newest open detachment and null otherwise", async () => {
    const { item, session } = heldTodo("payload");
    expect((await call("GET", `/api/sessions/${session.id}`)).body.todoDetachment).toBeNull();

    await operator(detachUrl(item.id, session.id));
    const detached = (await call("GET", `/api/sessions/${session.id}`)).body.todoDetachment;
    expect(detached).toMatchObject({ workItemId: item.id, createdBy: "operator" });
    expect(Object.keys(detached).sort()).toEqual(["createdAt", "createdBy", "workItemId"]);

    const listBody = (await call("GET", "/api/sessions")).body;
    const listed = (Array.isArray(listBody) ? listBody : listBody.sessions) as Array<{ id: string; todoDetachment?: unknown }>;
    expect(listed.find((entry) => entry.id === session.id)?.todoDetachment).toMatchObject({ workItemId: item.id });

    await operator(reattachUrl(item.id, session.id));
    expect((await call("GET", `/api/sessions/${session.id}`)).body.todoDetachment).toBeNull();
  });
});

describe("relinking a detached session over HTTP", () => {
  it("land_on_work_item on a Todo below the one it is detached from is a 409 with the code, and a Todo outside the tree lands", async () => {
    const { item, session } = heldTodo("relink over http");
    const child = workItems.createWorkItem({ title: "below", source: "human", parentId: item.id, department: "platform" });
    const outside = executingTodo("outside the tree");
    await operator(detachUrl(item.id, session.id));

    const refused = await callAs(session.id, "POST", `/api/work-items/${child.id}/capture-landing`, {});
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "SESSION_DETACHED_FROM_TODO", workItemId: item.id });
    expect(registry.getSession(session.id)?.workItemId ?? null).toBeNull();

    expect((await callAs(session.id, "POST", `/api/work-items/${outside.id}/capture-landing`, {})).status).toBe(200);
    expect(registry.getSession(session.id)?.workItemId).toBe(outside.id);
  });
});

describe("detach racing a delegation to the same employee", () => {
  it("a delegation that lands first is withdrawn by the detach, and the next one starts a new session", async () => {
    const { item, session } = heldTodo("delegation first");
    const landed = await delegateAsOperator(item.id, "first-worker");
    expect(landed.status).toBe(200);
    expect(landed.body.sessionId).toBe(session.id);
    expect(landed.body.reused).toBe(true);
    const { initDb } = await import("../../shared/db.js");
    const db = initDb();
    const pendingBefore = db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = 'todo-delegation'").pluck().get(session.id) as number;
    expect(pendingBefore).toBe(1);

    const detached = await operator(detachUrl(item.id, session.id), { stop: false });
    expect(detached.status).toBe(200);
    // The landed brief will not run for this Todo, whichever state it had reached: a queued one is withdrawn, one already
    // started has its record dropped. Either way nothing about the Todo is left waiting on the detached session.
    expect(db.prepare("SELECT COUNT(*) FROM work_item_delegation_briefs WHERE session_id = ?").pluck().get(session.id)).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM queue_items WHERE session_id = ? AND status = 'pending' AND id IN (SELECT queue_item_id FROM callback_deliveries WHERE source_kind = 'work-item' AND source_id = ?)").pluck().get(session.id, item.id)).toBe(0);

    const next = await delegateAsOperator(item.id, "first-worker");
    expect(next.status).toBe(201);
    expect(next.body.sessionId).not.toBe(session.id);
    expect(next.body.reused).not.toBe(true);
  });

  it("a delegation that comes after the detach starts a new session and delivers nothing to the detached one", async () => {
    const { item, session } = heldTodo("detach first");
    await operator(detachUrl(item.id, session.id), { stop: false });
    const { initDb } = await import("../../shared/db.js");
    const before = initDb().prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?").pluck().get(session.id);

    const delegated = await delegateAsOperator(item.id, "first-worker");

    expect(delegated.status).toBe(201);
    expect(delegated.body.sessionId).not.toBe(session.id);
    expect(initDb().prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?").pluck().get(session.id)).toBe(before);
    expect(registry.getSession(session.id)?.workItemId ?? null).toBeNull();
  });
});

describe("POST .../reattach is a link", () => {
  it("409s ANCESTOR_DETACHED, naming the Todo above, while the session is still detached from it", async () => {
    const parent = executingTodo("reattach above");
    const child = workItems.createWorkItem({ title: "reattach below", source: "human", status: "executing", assignee: "first-worker", department: "platform", parentId: parent.id });
    const session = linkedAttempt(child.id, "first-worker", "idle", "reattach-above");
    expect((await operator(detachUrl(child.id, session.id))).status).toBe(200);
    workItems.linkSession(parent.id, session.id);
    expect((await operator(detachUrl(parent.id, session.id))).status).toBe(200);

    const response = await operator(reattachUrl(child.id, session.id));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "ANCESTOR_DETACHED", sessionId: session.id, workItemId: parent.id });
    expect(response.body.error).toContain(parent.id);
    expect(registry.getSession(session.id)?.workItemId ?? null).toBeNull();
    expect(detachments.isDetachedFromTodo(session.id, child.id)).toBe(true);
  });

  it("passes a department refusal through as the link rule answers it, not as a re-attach code", async () => {
    const item = executingTodo("reattach scoped");
    const session = linkedAttempt(item.id, "first-worker", "idle", "reattach-scoped");
    expect((await operator(detachUrl(item.id, session.id))).status).toBe(200);
    const { initDb } = await import("../../shared/db.js");
    initDb().prepare("UPDATE sessions SET scope_department = ? WHERE id = ?").run("elsewhere", session.id);

    const response = await operator(reattachUrl(item.id, session.id));

    expect(response.status).toBe(409);
    expect(response.body.code).toBe("department-boundary");
    expect(response.body.error).toContain("elsewhere");
    expect(response.body).not.toHaveProperty("sessionId");
    expect(detachments.isDetachedFromTodo(session.id, item.id)).toBe(true);
  });
});
