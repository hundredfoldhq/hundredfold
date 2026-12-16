import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listWorkItemRuns, openWorkItemRun } from "../../work-items/runs.js";
import { transition } from "../../work-items/transitions.js";
import {
  assignAsOperator,
  assignedTodo,
  callAs,
  callAsOperator,
  delegate,
  dispatch,
  emitted,
  employeeSession,
  linkedAttempt,
  registry,
  sessionsOf,
  startDispatchHarness,
  stopDispatchHarness,
  workItems,
} from "./dispatch-assigned-harness.js";

/**
 * Dispatch on a Todo that is already being executed.
 *
 * Dispatch starts work; it never starts a second attempt beside one already
 * running, and when it refuses it does so at click time, before any
 * Dispatcher exists, rather than late inside the Dispatcher's session. A Todo
 * whose only linked attempt is an earlier Dispatcher is the stranded case the
 * button has to be able to restart.
 */

beforeAll(startDispatchHarness);
afterAll(stopDispatchHarness);

describe("Dispatch on a Todo that is already executing", () => {
  it("refuses at click time while an execution attempt is in flight, without starting a Dispatcher", async () => {
    const item = assignedTodo("Being worked right now");
    // Linked without a claim, the way cron starts work.
    const worker = linkedAttempt(item.id, "first-worker", "running", "worker:live");
    const sessionsBefore = registry.countSessions();

    const response = await dispatch(item.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: item.id, sessionId: worker.id });
    expect(response.body.error).toMatch(/already being worked by first-worker/);
    expect(registry.countSessions()).toBe(sessionsBefore);
    expect(sessionsOf(item.id, "todo-dispatcher")).toHaveLength(0);
  });

  it("refuses when the assignee's attempt is idle between turns, pointing at that session", async () => {
    const item = workItems.createWorkItem({
      title: "Producer waiting on review", source: "human", status: "executing", assignee: "first-worker", department: "platform",
    });
    const producer = linkedAttempt(item.id, "first-worker", "idle", "worker:idle");
    const sessionsBefore = registry.countSessions();

    const response = await dispatch(item.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", sessionId: producer.id });
    expect(response.body.error).toMatch(/idle between turns/);
    expect(registry.countSessions()).toBe(sessionsBefore);
  });

  it("lets Dispatch start a Todo whose idle assignee session the operator stopped, and keeps refusing the same session unstopped", async () => {
    const { markSessionStopped, clearSessionStopped } = await import("../../sessions/stopped-marker.js");
    const item = workItems.createWorkItem({
      title: "Producer stopped between turns", source: "human", status: "executing", assignee: "first-worker", department: "platform",
    });
    const producer = linkedAttempt(item.id, "first-worker", "idle", "worker:stopped-idle");

    // Stopping an idle session leaves it idle and records the stop.
    markSessionStopped(producer.id);
    expect(registry.getSession(producer.id)?.status).toBe("idle");
    const started = await dispatch(item.id);

    expect(started.status).toBe(201);
    expect(started.body.sessionId).not.toBe(producer.id);
    expect(registry.getSession(started.body.sessionId)?.employee).toBe("todo-dispatcher");
    expect(sessionsOf(item.id, "todo-dispatcher")).toHaveLength(1);

    // The same shape without the stop still holds: that session can take a message.
    const waiting = workItems.createWorkItem({
      title: "Producer idle, not stopped", source: "human", status: "executing", assignee: "first-worker", department: "platform",
    });
    const idle = linkedAttempt(waiting.id, "first-worker", "idle", "worker:idle-not-stopped");
    clearSessionStopped(idle.id);
    const refused = await dispatch(waiting.id);

    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", sessionId: idle.id });
    expect(sessionsOf(waiting.id, "todo-dispatcher")).toHaveLength(0);
  });

  it("tells open pages when the operator stops an idle session, so a Todo page can swap Resume for Dispatch", async () => {
    const item = workItems.createWorkItem({
      title: "Producer stopped from the chat", source: "human", status: "executing", assignee: "first-worker", department: "platform",
    });
    const producer = linkedAttempt(item.id, "first-worker", "idle", "worker:stop-route");
    const updates = () => emitted.filter((e) => e.event === "session:updated" && (e.payload as { sessionId?: string }).sessionId === producer.id);
    expect(updates()).toHaveLength(0);

    const stop = await callAsOperator("POST", `/api/sessions/${producer.id}/stop`);

    expect(stop.status).toBe(200);
    expect(stop.body).toMatchObject({ status: "stopped", noop: false, wasRunning: false });
    expect(registry.getSession(producer.id)?.status).toBe("idle");
    expect(updates()).toHaveLength(1);

    // Stopping again changes nothing, so nothing is announced.
    expect((await callAsOperator("POST", `/api/sessions/${producer.id}/stop`)).body).toMatchObject({ noop: true });
    expect(updates()).toHaveLength(1);
  });

  it("reports on the Todo's session list which linked sessions were stopped on purpose", async () => {
    const { markSessionStopped } = await import("../../sessions/stopped-marker.js");
    const item = workItems.createWorkItem({
      title: "One stopped, one waiting", source: "human", status: "executing", assignee: "first-worker", department: "platform",
    });
    const stopped = linkedAttempt(item.id, "first-worker", "idle", "worker:list-stopped");
    const waiting = linkedAttempt(item.id, "first-worker", "idle", "worker:list-waiting");
    markSessionStopped(stopped.id);

    const list = await callAsOperator("GET", `/api/work-items/${item.id}/sessions`);

    expect(list.status).toBe(200);
    const byId = new Map<string, { stopped?: boolean }>(list.body.map((s: { id: string; stopped?: boolean }) => [s.id, s]));
    expect(byId.get(stopped.id)?.stopped).toBe(true);
    expect(byId.get(waiting.id)?.stopped).toBe(false);
  });

  // The stranded shape the bug report came from: the only execute link is an
  // earlier Dispatcher's, which routes and never works. Dispatch is the way out.
  it("restarts a Todo whose only linked attempt is an earlier Dispatcher, and the new one can delegate", async () => {
    const item = assignedTodo("Left executing by a Dispatcher that stopped");
    const first = await dispatch(item.id);
    registry.updateSession(first.body.sessionId, { status: "idle" });
    const { releaseWorkItemClaimForSession } = await import("../../work-items/claims.js");
    releaseWorkItemClaimForSession(first.body.sessionId);
    expect(workItems.getWorkItem(item.id)?.status).toBe("executing");

    const again = await dispatch(item.id);

    expect(again.status).toBe(201);
    expect(again.body.sessionId).not.toBe(first.body.sessionId);
    expect((await delegate(again.body.sessionId, item.id, "first-worker")).status).toBe(201);
  });

  it("lets Dispatch start a reassigned Todo whose idle attempt belongs to the previous assignee", async () => {
    const item = workItems.createWorkItem({
      title: "Handed to someone new", source: "human", status: "executing", assignee: "second-worker", department: "platform",
    });
    linkedAttempt(item.id, "first-worker", "idle", "worker:previous");

    const response = await dispatch(item.id);

    expect(response.status).toBe(201);
    expect(registry.getSession(response.body.sessionId)?.employee).toBe("todo-dispatcher");
  });

  // The Dispatcher's own execute link must not let it, or a second Dispatcher,
  // run beside the employee it handed the Todo to.
  it("after the hand-off, refuses a second Dispatch while the delegate works instead of reusing the Dispatcher", async () => {
    const item = assignedTodo("Handed off and in progress");
    const dispatcherId = (await dispatch(item.id)).body.sessionId as string;
    const delegated = await delegate(dispatcherId, item.id, "first-worker");
    expect(delegated.status).toBe(201);

    const again = await dispatch(item.id);

    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", sessionId: delegated.body.sessionId });
    expect(sessionsOf(item.id, "todo-dispatcher")).toHaveLength(1);
    expect(sessionsOf(item.id, "first-worker")).toHaveLength(1);

    // Nor can the Dispatcher hand it on a second time: its standing ended at the hand-off.
    const twice = await delegate(dispatcherId, item.id, "second-worker");
    expect(twice.status).toBe(403);
    expect(sessionsOf(item.id, "second-worker")).toHaveLength(0);
  });
});

// A session carries one Todo link. One busy on another Todo that starts a second
// by setting its status is linked to the second by nothing, so the link scan
// cannot see it: its run, or failing that the status move, is what is left.
describe("Dispatch on a Todo whose session is not linked to it", () => {
  // The status move alone, as the status route records it for a session actor.
  function moveToExecuting(id: string, sessionId: string) {
    transition(id, "executing", `session:${sessionId}`, { manual: true, agent: true, callerSessionId: sessionId });
  }

  function busyElsewhere(employee: string, ref: string) {
    const session = employeeSession(employee, ref);
    const other = workItems.createWorkItem({ title: `Busy ${ref}`, source: "human", status: "executing", assignee: employee, department: "platform" });
    workItems.linkSession(other.id, session.id);
    registry.updateSession(session.id, { status: "running" });
    return session;
  }

  it("refuses a Todo that session started itself through the routes, naming the session", async () => {
    const session = busyElsewhere("first-worker", "worker:busy-route");
    const created = await callAs(session.id, "POST", "/api/work-items", { title: "Started from a busy session", autoStart: false });
    const id = created.body.workItem.id as string;
    expect((await callAs(session.id, "POST", `/api/work-items/${id}/assign`, { assignee: "first-worker" })).status).toBe(200);
    expect((await callAs(session.id, "POST", `/api/work-items/${id}/status`, { status: "executing" })).status).toBe(200);
    expect(registry.getSession(session.id)?.workItemId).not.toBe(id);
    expect(listWorkItemRuns(id).map((run) => run.sessionId)).toEqual([session.id]);
    const sessionsBefore = registry.countSessions();

    const response = await dispatch(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: id, sessionId: session.id });
    expect(response.body.error).toContain(session.id);
    expect(registry.countSessions()).toBe(sessionsBefore);
    expect(sessionsOf(id, "todo-dispatcher")).toHaveLength(0);
  });

  // An operator chat has no employee at all. It creates a Todo, hands it to an
  // employee and moves it to executing itself, then keeps working it.
  it("refuses a Todo a running chat session with no employee started and assigned to someone else", async () => {
    const chat = registry.createSession({ engine: "codex", source: "web", sourceRef: "chat:operator-run", connector: "web", prompt: "build it" });
    registry.updateSession(chat.id, { status: "running" });
    const created = await callAs(chat.id, "POST", "/api/work-items", { title: "Chat-run Todo", autoStart: false });
    const id = created.body.workItem.id as string;
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/assign`, { assignee: "first-worker" })).status).toBe(200);
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/status`, { status: "executing" })).status).toBe(200);
    const sessionsBefore = registry.countSessions();

    const response = await dispatch(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: id, sessionId: chat.id });
    expect(response.body.error).toContain(chat.id);
    expect(response.body.error).toMatch(/already being worked by a chat session/);
    expect(registry.countSessions()).toBe(sessionsBefore);
    expect(sessionsOf(id, "todo-dispatcher")).toHaveLength(0);
  });

  it("starts the Dispatcher once the Todo a running chat started is reassigned to somebody else", async () => {
    const chat = registry.createSession({ engine: "codex", source: "web", sourceRef: "chat:operator-reassign", connector: "web", prompt: "build it" });
    registry.updateSession(chat.id, { status: "running" });
    const created = await callAs(chat.id, "POST", "/api/work-items", { title: "Chat-run Todo, then handed on", autoStart: false });
    const id = created.body.workItem.id as string;
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/assign`, { assignee: "first-worker" })).status).toBe(200);
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/status`, { status: "executing" })).status).toBe(200);
    expect((await dispatch(id)).status).toBe(409);

    expect((await assignAsOperator(id, "second-worker")).status).toBe(200);

    expect((await dispatch(id)).status).toBe(201);
  });

  // A chat may start the Todo before it names anybody: the move then records
  // no assignee, and the chat's own assignment afterwards must not release it.
  it("refuses a Todo a running chat moved to executing before assigning it", async () => {
    const chat = registry.createSession({ engine: "codex", source: "web", sourceRef: "chat:operator-start-first", connector: "web", prompt: "build it" });
    registry.updateSession(chat.id, { status: "running" });
    const created = await callAs(chat.id, "POST", "/api/work-items", { title: "Chat-run Todo, started unassigned", autoStart: false });
    const id = created.body.workItem.id as string;
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/status`, { status: "executing" })).status).toBe(200);
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/assign`, { assignee: "first-worker" })).status).toBe(200);
    const sessionsBefore = registry.countSessions();

    const response = await dispatch(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: id, sessionId: chat.id });
    expect(registry.countSessions()).toBe(sessionsBefore);

    // The chat's own reassignment is still its own work.
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/assign`, { assignee: "second-worker" })).status).toBe(200);
    expect((await dispatch(id)).status).toBe(409);

    // The operator handing it on releases it, even back to the same assignee.
    expect((await assignAsOperator(id, "first-worker")).status).toBe(200);
    expect((await dispatch(id)).status).toBe(201);
  });

  it("refuses a Todo a running chat moved to executing and never assigned, until the operator assigns it", async () => {
    const chat = registry.createSession({ engine: "codex", source: "web", sourceRef: "chat:operator-unassigned", connector: "web", prompt: "build it" });
    registry.updateSession(chat.id, { status: "running" });
    const created = await callAs(chat.id, "POST", "/api/work-items", { title: "Chat-run Todo, never assigned", autoStart: false });
    const id = created.body.workItem.id as string;
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/status`, { status: "executing" })).status).toBe(200);
    expect(workItems.getWorkItem(id)?.assignee).toBeNull();
    const sessionsBefore = registry.countSessions();

    const response = await dispatch(id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", workItemId: id, sessionId: chat.id });
    // The way past it names matches what releases a chat: somebody else's reassignment, not its own.
    expect(response.body.error).toMatch(/only when somebody other than that chat does it/);
    expect(registry.countSessions()).toBe(sessionsBefore);
    expect(sessionsOf(id, "todo-dispatcher")).toHaveLength(0);

    expect((await assignAsOperator(id, "first-worker")).status).toBe(200);
    expect((await dispatch(id)).status).toBe(201);
  });

  it("lets Dispatch start a chat-run Todo once the operator names a person over the chat's @operator assignee", async () => {
    const chat = registry.createSession({ engine: "codex", source: "web", sourceRef: "chat:operator-person", connector: "web", prompt: "build it" });
    registry.updateSession(chat.id, { status: "running" });
    const created = await callAs(chat.id, "POST", "/api/work-items", { title: "Chat-run Todo, waiting on the operator", autoStart: false });
    const id = created.body.workItem.id as string;
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/status`, { status: "executing" })).status).toBe(200);
    expect((await callAs(chat.id, "POST", `/api/work-items/${id}/assign`, { assignee: "@operator" })).status).toBe(200);
    expect((await dispatch(id)).status).toBe(409);

    const item = workItems.getWorkItem(id)!;
    workItems.updateWorkItemConditional(id, { humanAssignee: "user:reviewer" }, { expectedVersion: item.version, actor: "operator" });
    expect(workItems.getWorkItem(id)?.assignee).toBeNull();

    expect((await dispatch(id)).status).toBe(201);
  });

  it("lets Dispatch start a chat-run Todo once another session or the operator's edit has handed it on", async () => {
    const other = registry.createSession({ engine: "codex", source: "web", sourceRef: "chat:operator-other", connector: "web", prompt: "triage" });
    for (const handOn of ["another session", "the operator's edit"] as const) {
      const chat = registry.createSession({ engine: "codex", source: "web", sourceRef: `chat:operator-${handOn}`, connector: "web", prompt: "build it" });
      registry.updateSession(chat.id, { status: "running" });
      const created = await callAs(chat.id, "POST", "/api/work-items", { title: `Chat-run Todo, handed on by ${handOn}`, autoStart: false });
      const id = created.body.workItem.id as string;
      expect((await callAs(chat.id, "POST", `/api/work-items/${id}/status`, { status: "executing" })).status).toBe(200);
      expect((await callAs(chat.id, "POST", `/api/work-items/${id}/assign`, { assignee: "first-worker" })).status).toBe(200);
      expect((await dispatch(id)).status, handOn).toBe(409);

      if (handOn === "another session") {
        expect((await callAs(other.id, "POST", `/api/work-items/${id}/assign`, { assignee: "second-worker" })).status).toBe(200);
      } else {
        const item = workItems.getWorkItem(id)!;
        workItems.updateWorkItemConditional(id, { assignee: "second-worker" }, { expectedVersion: item.version, actor: "operator" });
      }
      expect(workItems.getWorkItem(id)?.assignee).toBe("second-worker");

      expect((await dispatch(id)).status, handOn).toBe(201);
    }
  });

  it("starts the Dispatcher when the chat that started the Todo is idle between turns or has failed", async () => {
    for (const status of ["idle", "error"] as const) {
      const chat = registry.createSession({ engine: "codex", source: "web", sourceRef: `chat:operator-${status}`, connector: "web", prompt: "build it" });
      const item = assignedTodo(`Started by a chat that is ${status}`);
      moveToExecuting(item.id, chat.id);
      registry.updateSession(chat.id, { status });

      expect((await dispatch(item.id)).status, status).toBe(201);
    }
  });

  it("refuses on the run alone when the status move left no event naming the session", async () => {
    const session = busyElsewhere("first-worker", "worker:busy-run");
    const item = workItems.createWorkItem({ title: "Run only", source: "human", status: "executing", assignee: "first-worker", department: "platform" });
    openWorkItemRun({ workItemId: item.id, sessionId: session.id });

    const response = await dispatch(item.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", sessionId: session.id });
  });

  it("refuses on the status move alone for a Todo started before runs were kept for such starts", async () => {
    const session = busyElsewhere("first-worker", "worker:busy-event");
    const item = assignedTodo("Event only");
    moveToExecuting(item.id, session.id);
    expect(listWorkItemRuns(item.id)).toEqual([]);

    const response = await dispatch(item.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", sessionId: session.id });
  });

  it("starts the Dispatcher when the session that started it has stopped, failed or settled", async () => {
    for (const status of ["error", "interrupted"] as const) {
      const session = busyElsewhere("first-worker", `worker:gone-${status}`);
      const item = assignedTodo(`Started by a ${status} session`);
      moveToExecuting(item.id, session.id);
      openWorkItemRun({ workItemId: item.id, sessionId: session.id });
      registry.updateSession(session.id, { status });

      const response = await dispatch(item.id);

      expect(response.status, status).toBe(201);
    }
  });

  it("starts the Dispatcher when the session that started it was archived or stopped on purpose", async () => {
    const archived = busyElsewhere("first-worker", "worker:archived");
    const first = assignedTodo("Started by an archived session");
    moveToExecuting(first.id, archived.id);
    registry.updateSession(archived.id, { status: "idle", archivedAt: new Date().toISOString() });
    expect((await dispatch(first.id)).status).toBe(201);

    const stopped = busyElsewhere("first-worker", "worker:stopped");
    const second = assignedTodo("Started by a stopped session");
    moveToExecuting(second.id, stopped.id);
    registry.updateSession(stopped.id, { status: "idle" });
    const { markSessionStopped } = await import("../../sessions/stopped-marker.js");
    markSessionStopped(stopped.id);
    expect((await dispatch(second.id)).status).toBe(201);
  });

  it("leaves a session linked to the Todo itself to the link scan, whatever its status moves say", async () => {
    // A reviewer's link is not an attempt, so its own move to executing refuses nothing.
    const reviewer = employeeSession("first-worker", "worker:reviewer");
    const item = assignedTodo("Moved by its reviewer");
    workItems.linkSession(item.id, reviewer.id, null, "review");
    registry.updateSession(reviewer.id, { status: "running" });
    moveToExecuting(item.id, reviewer.id);
    openWorkItemRun({ workItemId: item.id, sessionId: reviewer.id });

    expect((await dispatch(item.id)).status).toBe(201);
  });

  it("refuses a Todo a board hook's session moved to executing before the operator assigned it to that employee", async () => {
    const hook = registry.createSession({ engine: "codex", source: "hook", sourceRef: "hook:f1", employee: "first-worker", prompt: "act on it" });
    const item = workItems.createWorkItem({ title: "Started by a hook", source: "human", status: "backlog", department: "platform" });
    workItems.linkSession(item.id, hook.id, "hook:triage", "consult", { via: "hook", hook: "triage" });
    registry.updateSession(hook.id, { status: "running" });
    moveToExecuting(item.id, hook.id);
    await assignAsOperator(item.id, "first-worker");

    const response = await dispatch(item.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: "TODO_ALREADY_EXECUTING", sessionId: hook.id });
  });

  it("does not count a session of somebody else, or a run that has ended", async () => {
    const stranger = busyElsewhere("second-worker", "worker:stranger");
    const item = assignedTodo("Started by a stranger");
    moveToExecuting(item.id, stranger.id);
    openWorkItemRun({ workItemId: item.id, sessionId: stranger.id });
    expect((await dispatch(item.id)).status).toBe(201);

    const own = busyElsewhere("first-worker", "worker:ended");
    const second = workItems.createWorkItem({ title: "Run ended", source: "human", status: "executing", assignee: "first-worker", department: "platform" });
    const run = openWorkItemRun({ workItemId: second.id, sessionId: own.id });
    const { closeWorkItemRun } = await import("../../work-items/runs.js");
    closeWorkItemRun(run.id, { outcome: "completed" });
    expect((await dispatch(second.id)).status).toBe(201);
  });
});
